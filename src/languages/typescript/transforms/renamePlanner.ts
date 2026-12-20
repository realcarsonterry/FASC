import { Node } from "ts-morph";
import type { SourceFile, ts } from "ts-morph";
import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { formatSymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ApiScopeRequest } from "../../contracts/public.js";
import type {
  PlannedFileChange,
  PlannedRenameEdit,
  PublicExportRenamePolicy,
  RefactoringError,
  RenameEditKind,
  RenameSymbolPlanPayload,
  RenameSymbolTransformPlan,
} from "../../contracts/public.js";
import { computeTransformPlanFingerprint } from "./movePlanner.js";
import { normalizeEditsToLfOffsets } from "./renameApplier.js";
import { detectPublicApiImpact } from "./renamePublicApiCheck.js";
import { checkRenameScopeConflicts } from "./renameScopeChecker.js";
import type { CheckedRenameCandidate } from "./renameSupportChecker.js";

function classifyParentNodeKind(
  node: Node,
  parent: Node,
  filePath: WorkspacePath,
  suffixText: string | undefined,
  unaliasedImportFiles: Set<WorkspacePath>,
): RenameEditKind {
  if (Node.isShorthandPropertyAssignment(parent) && parent.getNameNode() === node) {
    return "shorthand-property";
  }
  if (Node.isBindingElement(parent) && parent.getNameNode() === node) {
    return "binding-element";
  }
  if (Node.isImportSpecifier(parent)) {
    if (parent.getAliasNode() === undefined && !(suffixText ?? "").includes(" as ")) {
      unaliasedImportFiles.add(filePath);
    }
    return "import-specifier";
  }
  if (Node.isExportSpecifier(parent)) {
    return "export-specifier";
  }
  if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === node) {
    return "namespace-member";
  }
  return "reference";
}

function classifyRenameNodeKind(
  candidate: CheckedRenameCandidate,
  filePath: WorkspacePath,
  sourceFile: SourceFile,
  start: number,
  suffixText: string | undefined,
  unaliasedImportFiles: Set<WorkspacePath>,
): RenameEditKind {
  if (
    filePath === candidate.sourcePath &&
    start === candidate.indexedSymbol.referenceTargetNode.getStart()
  ) {
    return "declaration";
  }
  const node = sourceFile.getDescendantAtPos(start);
  const parent = node?.getParent();
  if (node === undefined || parent === undefined) {
    return "reference";
  }
  return classifyParentNodeKind(node, parent, filePath, suffixText, unaliasedImportFiles);
}

function convertLocationToEdit(
  managedProject: ManagedTsProject,
  candidate: CheckedRenameCandidate,
  loc: ts.RenameLocation,
  unaliasedImportFiles: Set<WorkspacePath>,
): Result<PlannedRenameEdit, RefactoringError> {
  const resolvedPath = managedProject.boundary.toWorkspacePath(loc.fileName);
  const sourceFile = resolvedPath.ok ? managedProject.getSourceFile(resolvedPath.value) : null;
  if (!resolvedPath.ok || sourceFile === null) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: "Rename touches a file outside the managed TypeScript workspace boundary and is rejected fail-closed.",
      evidence: { symbolId: candidate.indexedSymbol.symbolId, file: candidate.sourcePath },
    });
  }
  if (sourceFile.isDeclarationFile()) {
    return err({
      code: "UNSUPPORTED_AMBIENT_DECLARATION",
      message: `Rename touches declaration file '${resolvedPath.value}', which is unsupported in v1.`,
      evidence: { symbolId: candidate.indexedSymbol.symbolId, file: resolvedPath.value },
    });
  }

  const start = loc.textSpan.start;
  const end = start + loc.textSpan.length;
  const oldText = sourceFile.getFullText().slice(start, end);
  if (oldText !== candidate.indexedSymbol.name) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Semantic rename span mismatch in '${resolvedPath.value}' (expected '${candidate.indexedSymbol.name}', found '${oldText}').`,
      evidence: { symbolId: candidate.indexedSymbol.symbolId, file: resolvedPath.value },
    });
  }

  const { line, column } = sourceFile.getLineAndColumnAtPos(start);
  const kind = classifyRenameNodeKind(
    candidate,
    resolvedPath.value,
    sourceFile,
    start,
    loc.suffixText,
    unaliasedImportFiles,
  );
  return ok({
    file: resolvedPath.value,
    start,
    end,
    line,
    column,
    oldText,
    replacementText: `${loc.prefixText ?? ""}${candidate.newName}${loc.suffixText ?? ""}`,
    kind,
  });
}

function sortAndVerifyNonOverlappingEdits(
  edits: PlannedRenameEdit[],
  symbolId: string,
): Result<readonly PlannedRenameEdit[], RefactoringError> {
  edits.sort((left, right) => {
    const fileCmp = compareWorkspacePaths(left.file, right.file);
    if (fileCmp !== 0) {
      return fileCmp;
    }
    return left.start !== right.start ? left.start - right.start : left.end - right.end;
  });

  for (let i = 1; i < edits.length; i += 1) {
    const prev = edits[i - 1];
    const curr = edits[i];
    if (prev !== undefined && curr !== undefined && prev.file === curr.file && prev.end > curr.start) {
      return err({
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `Overlapping semantic rename spans detected in '${curr.file}'.`,
        evidence: { symbolId, file: curr.file },
      });
    }
  }
  return ok(edits);
}

function collectSemanticRenameEdits(
  managedProject: ManagedTsProject,
  candidate: CheckedRenameCandidate,
  rawLocations: readonly ts.RenameLocation[],
): Result<
  {
    readonly edits: readonly PlannedRenameEdit[];
    readonly unaliasedImportFiles: ReadonlySet<WorkspacePath>;
  },
  RefactoringError
> {
  const deduped = new Map<string, PlannedRenameEdit>();
  const unaliasedImportFiles = new Set<WorkspacePath>();

  for (const loc of rawLocations) {
    const converted = convertLocationToEdit(managedProject, candidate, loc, unaliasedImportFiles);
    if (!converted.ok) {
      return converted;
    }
    const edit = converted.value;
    const key = `${edit.file}:${String(edit.start)}:${String(edit.end)}`;
    const existing = deduped.get(key);
    if (existing !== undefined) {
      if (existing.replacementText !== edit.replacementText) {
        return err({
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Conflicting rename edits produced at '${edit.file}' offset ${String(edit.start)}.`,
          evidence: { symbolId: candidate.indexedSymbol.symbolId, file: edit.file },
        });
      }
      continue;
    }
    deduped.set(key, edit);
  }

  const verified = sortAndVerifyNonOverlappingEdits(
    [...deduped.values()],
    candidate.indexedSymbol.symbolId,
  );
  if (!verified.ok) {
    return verified;
  }
  return ok({ edits: verified.value, unaliasedImportFiles });
}

function buildRenameFileChanges(
  managedProject: ManagedTsProject,
  candidate: CheckedRenameCandidate,
  edits: readonly PlannedRenameEdit[],
): {
  readonly fileChanges: readonly PlannedFileChange[];
  readonly expectedFileFingerprints: Readonly<Record<string, string | null>>;
} {
  const expectedFileFingerprints: Record<string, string | null> = {
    [candidate.sourcePath]: candidate.sourceFingerprint,
  };
  const fileChanges: PlannedFileChange[] = [
    {
      file: candidate.sourcePath,
      action: "modify",
      role: "source",
      expectedBeforeFingerprint: candidate.sourceFingerprint,
    },
  ];

  const consumerPaths = [...new Set(edits.map((edit) => edit.file))]
    .filter((filePath) => filePath !== candidate.sourcePath)
    .sort(compareWorkspacePaths);

  for (const consumerPath of consumerPaths) {
    const sf = managedProject.getSourceFile(consumerPath);
    const fingerprint = sf !== null ? computeContentFingerprint(sf.getFullText()) : null;
    expectedFileFingerprints[consumerPath] = fingerprint;
    fileChanges.push({
      file: consumerPath,
      action: "modify",
      role: "consumer",
      expectedBeforeFingerprint: fingerprint,
    });
  }

  return { fileChanges, expectedFileFingerprints };
}

function assembleRenamePlan(params: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedRenameCandidate;
  readonly edits: readonly PlannedRenameEdit[];
  readonly affectsPublicApi: boolean;
  readonly publicApiEntryFilesAffected: readonly WorkspacePath[];
}): Result<RenameSymbolTransformPlan, RefactoringError> {
  const { managedProject, candidate } = params;
  const edits = normalizeEditsToLfOffsets(managedProject, params.edits);
  const newIdResult = formatSymbolId({
    file: candidate.sourcePath,
    kind: candidate.symbolKind,
    name: candidate.newName,
  });
  if (!newIdResult.ok) {
    return err({
      code: "INVALID_NEW_NAME",
      message: newIdResult.error.message,
      evidence: { symbolId: candidate.indexedSymbol.symbolId, file: candidate.sourcePath },
    });
  }

  const { fileChanges, expectedFileFingerprints } = buildRenameFileChanges(
    managedProject,
    candidate,
    edits,
  );
  const payload: RenameSymbolPlanPayload = {
    schemaVersion: "1.0",
    operation: "renameSymbol",
    tsconfigPath: managedProject.tsconfigPath,
    symbolId: candidate.indexedSymbol.symbolId,
    newSymbolId: newIdResult.value,
    symbolName: candidate.indexedSymbol.name,
    newName: candidate.newName,
    symbolKind: candidate.symbolKind,
    wasExported: candidate.indexedSymbol.isExported,
    affectsPublicApi: params.affectsPublicApi,
    publicApiEntryFilesAffected: params.publicApiEntryFilesAffected,
    sourceFile: candidate.sourcePath,
    sourceFingerprint: candidate.sourceFingerprint,
    expectedFileFingerprints,
    edits,
    fileChanges,
  };
  return ok({ ...payload, planFingerprint: computeTransformPlanFingerprint(payload) });
}

export function buildRenameSymbolPlan(input: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedRenameCandidate;
  readonly publicExportPolicy?: PublicExportRenamePolicy;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
}): Result<RenameSymbolTransformPlan, RefactoringError> {
  const { managedProject, candidate } = input;
  const rawLocations = managedProject
    .getLanguageService()
    .compilerObject.findRenameLocations(
      candidate.sourceFile.getFilePath(),
      candidate.indexedSymbol.referenceTargetNode.getStart(),
      false,
      false,
      { providePrefixAndSuffixTextForRename: true },
    );
  if (rawLocations === undefined || rawLocations.length === 0) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `TypeScript Language Service could not compute semantic rename locations for '${candidate.indexedSymbol.name}'.`,
      evidence: {
        symbolId: candidate.indexedSymbol.symbolId,
        file: candidate.sourcePath,
        position: candidate.indexedSymbol.position,
      },
    });
  }

  const editsResult = collectSemanticRenameEdits(managedProject, candidate, rawLocations);
  if (!editsResult.ok) {
    return editsResult;
  }

  const conflictErr = checkRenameScopeConflicts({
    managedProject,
    candidate,
    edits: editsResult.value.edits,
    unaliasedImportFiles: editsResult.value.unaliasedImportFiles,
  });
  if (conflictErr !== null) {
    return err(conflictErr);
  }

  const publicApiImpact = detectPublicApiImpact({
    managedProject,
    candidate,
    edits: editsResult.value.edits,
    ...(input.publicApiEntryFiles !== undefined
      ? { publicApiEntryFiles: input.publicApiEntryFiles }
      : {}),
    ...(input.publicApiScope !== undefined ? { publicApiScope: input.publicApiScope } : {}),
  });
  if (publicApiImpact.affectsPublicApi && (input.publicExportPolicy ?? "block") === "block") {
    return err({
      code: "PUBLIC_API_RENAME_BLOCKED",
      message: `Renaming '${candidate.indexedSymbol.name}' to '${candidate.newName}' would alter Public API export(s) in ${publicApiImpact.publicApiEntryFilesAffected.join(", ")}.`,
      evidence: {
        symbolId: candidate.indexedSymbol.symbolId,
        file: candidate.sourcePath,
        position: candidate.indexedSymbol.position,
      },
    });
  }

  return assembleRenamePlan({
    managedProject,
    candidate,
    edits: editsResult.value.edits,
    affectsPublicApi: publicApiImpact.affectsPublicApi,
    publicApiEntryFilesAffected: publicApiImpact.publicApiEntryFilesAffected,
  });
}
