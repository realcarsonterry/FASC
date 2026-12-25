import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { formatSymbolId, parseSymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PlanRenameSymbolInput,
  PlannedFileChange,
  PlannedRenameEdit,
  RefactoringError,
  RenameSymbolPlanPayload,
  RenameSymbolTransformPlan,
  SupportedRenameSymbolKind,
} from "../../contracts/public.js";
import { openPythonProjectContext } from "../runtime/pythonProjectContext.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import { buildPythonTransformProjectIndex } from "./pythonModuleIndex.js";
import type { PythonTopLevelDecl, PythonTransformProjectIndex } from "./pythonModuleIndex.js";
import { bindPythonRenameEdits } from "./pythonReferenceBinder.js";
import { computePythonRenameClosure } from "./pythonRenameClosure.js";
import { detectPythonPublicApiImpact } from "./pythonRenamePublicApiCheck.js";
import type { PythonPublicApiImpactResult } from "./pythonRenamePublicApiCheck.js";
import { runPythonRenameSafetyGuards } from "./pythonRenameSafetyGuards.js";
import {
  computePythonRenamePlanFingerprint,
  isPythonDunderName,
  resolvePythonProjectUnit,
  validatePythonNewIdentifierName,
} from "./pythonRenameValidation.js";

const SUPPORTED_PYTHON_RENAME_KINDS: ReadonlySet<string> = new Set([
  "function",
  "class",
  "constant",
  "variable",
]);

function isSupportedPythonRenameKind(kind: string): kind is SupportedRenameSymbolKind {
  return SUPPORTED_PYTHON_RENAME_KINDS.has(kind);
}

function validateTargetDeclaration(
  target: PythonTopLevelDecl,
  newName: string,
): Result<SupportedRenameSymbolKind, RefactoringError> {
  if (!target.topLevel || !isSupportedPythonRenameKind(target.kind)) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Python symbol kind '${target.kind}' (${target.qualifiedName}) is not supported for Tier 0 native renameSymbol.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (isPythonDunderName(target.shortName)) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Python dunder symbol '${target.shortName}' has special runtime semantics and cannot be renamed.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.isDecorated) {
    return err({
      code: "UNSUPPORTED_DECORATOR",
      message: `Decorated Python symbol '${target.shortName}' may have runtime binding or registration side effects; refusing native renameSymbol fail-closed.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.hasMetaclass) {
    return err({
      code: "UNSAFE_DYNAMIC_USAGE",
      message: `Python class '${target.shortName}' uses a custom metaclass; refusing native renameSymbol fail-closed.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.isDuplicate) {
    return err({
      code: "UNSUPPORTED_DECLARATION_MERGING",
      message: `Duplicate Python declaration '${target.shortName}' in '${target.file}' is not supported for native renameSymbol.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.shortName === newName) {
    return err({
      code: "SAME_SYMBOL_NAME",
      message: `Symbol '${target.qualifiedName}' already has name '${newName}'.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  return ok(target.kind);
}

interface ResolvedPythonRenameTarget {
  readonly sourceFile: ParsedPythonFile;
  readonly sourceFingerprint: string;
  readonly projectIndex: PythonTransformProjectIndex;
  readonly target: PythonTopLevelDecl;
  readonly symbolKind: SupportedRenameSymbolKind;
}

function resolveValidatedTarget(
  context: PythonProjectContext,
  input: PlanRenameSymbolInput,
  parsedSymbolFile: WorkspacePath,
  rawSymbolId: string,
): Result<ResolvedPythonRenameTarget, RefactoringError> {
  const sourceFile = context.filesByPath.get(parsedSymbolFile);
  if (sourceFile === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Python source file '${parsedSymbolFile}' was not found in project '${context.projectUnit.projectId}'.`,
      evidence: { symbolId: input.symbolId, file: parsedSymbolFile },
    });
  }

  const sourceFingerprint = computeContentFingerprint(sourceFile.sourceText);
  if (
    input.expectedSourceFingerprint !== undefined &&
    input.expectedSourceFingerprint !== sourceFingerprint
  ) {
    return err({
      code: "STALE_SOURCE_FINGERPRINT",
      message: `Source file '${sourceFile.workspacePath}' changed since expectedSourceFingerprint was captured.`,
      evidence: { symbolId: input.symbolId, file: sourceFile.workspacePath },
    });
  }

  const projectIndex = buildPythonTransformProjectIndex(context);
  const fileIndex = projectIndex.fileIndexByPath.get(sourceFile.workspacePath);
  const target = fileIndex?.decls.find((decl) => decl.symbolId === rawSymbolId);
  if (target === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Symbol '${input.symbolId}' was not found in '${sourceFile.workspacePath}'.`,
      evidence: { symbolId: input.symbolId, file: sourceFile.workspacePath },
    });
  }

  const kindRes = validateTargetDeclaration(target, input.newName);
  if (!kindRes.ok) return kindRes;

  return ok({
    sourceFile,
    sourceFingerprint,
    projectIndex,
    target,
    symbolKind: kindRes.value,
  });
}

function buildPythonRenameFileChanges(
  context: PythonProjectContext,
  sourceFile: ParsedPythonFile,
  sourceFingerprint: string,
  edits: readonly PlannedRenameEdit[],
): {
  readonly fileChanges: readonly PlannedFileChange[];
  readonly expectedFileFingerprints: Readonly<Record<string, string | null>>;
} {
  const expectedFileFingerprints: Record<string, string | null> = {
    [sourceFile.workspacePath]: sourceFingerprint,
  };
  const fileChanges: PlannedFileChange[] = [
    {
      file: sourceFile.workspacePath,
      action: "modify",
      role: "source",
      expectedBeforeFingerprint: sourceFingerprint,
    },
  ];

  const consumerPaths = [...new Set(edits.map((edit) => edit.file))]
    .filter((filePath) => filePath !== sourceFile.workspacePath)
    .sort(compareWorkspacePaths);

  for (const consumerPath of consumerPaths) {
    const file = context.filesByPath.get(consumerPath);
    const fingerprint = file !== undefined ? computeContentFingerprint(file.sourceText) : null;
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

function assemblePythonRenamePlan(params: {
  readonly context: PythonProjectContext;
  readonly resolved: ResolvedPythonRenameTarget;
  readonly newName: string;
  readonly edits: readonly PlannedRenameEdit[];
  readonly impact: PythonPublicApiImpactResult;
}): Result<RenameSymbolTransformPlan, RefactoringError> {
  const { context, resolved, newName, edits, impact } = params;
  const { sourceFile, sourceFingerprint, target, symbolKind } = resolved;
  const newSymbolIdRes = formatSymbolId({
    file: sourceFile.workspacePath,
    kind: symbolKind,
    name: newName,
  });
  if (!newSymbolIdRes.ok) {
    return err({
      code: "INVALID_NEW_NAME",
      message: newSymbolIdRes.error.message,
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath },
    });
  }

  const manifestPath = context.config.manifestPath ?? sourceFile.workspacePath;
  const { fileChanges, expectedFileFingerprints } = buildPythonRenameFileChanges(
    context,
    sourceFile,
    sourceFingerprint,
    edits,
  );
  const payload: RenameSymbolPlanPayload = {
    schemaVersion: "1.0",
    operation: "renameSymbol",
    tsconfigPath: manifestPath,
    projectConfigPath: manifestPath,
    symbolId: target.symbolId,
    newSymbolId: newSymbolIdRes.value,
    symbolName: target.qualifiedName,
    newName,
    symbolKind,
    wasExported: target.isExported,
    affectsPublicApi: impact.affectsPublicApi,
    publicApiEntryFilesAffected: impact.publicApiEntryFilesAffected,
    sourceFile: sourceFile.workspacePath,
    sourceFingerprint,
    expectedFileFingerprints,
    edits,
    fileChanges,
  };
  return ok({ ...payload, planFingerprint: computePythonRenamePlanFingerprint(payload) });
}

function planRenameInsideContext(
  context: PythonProjectContext,
  input: PlanRenameSymbolInput,
  parsedSymbolFile: WorkspacePath,
  rawSymbolId: string,
): Result<RenameSymbolTransformPlan, RefactoringError> {
  const resolvedRes = resolveValidatedTarget(context, input, parsedSymbolFile, rawSymbolId);
  if (!resolvedRes.ok) return resolvedRes;
  const resolved = resolvedRes.value;
  const { projectIndex, target } = resolved;

  const closureRes = computePythonRenameClosure(projectIndex, target);
  if (!closureRes.ok) return closureRes;
  const closure = closureRes.value;

  const safetyErr = runPythonRenameSafetyGuards({
    context,
    projectIndex,
    exposedFiles: closure.exposedFiles,
    scopeFiles: closure.scopeFiles,
    target,
    newName: input.newName,
  });
  if (safetyErr !== null) return err(safetyErr);

  const editsRes = bindPythonRenameEdits({
    projectIndex,
    closure,
    target,
    newName: input.newName,
  });
  if (!editsRes.ok) return editsRes;

  const { impact, blockedError } = detectPythonPublicApiImpact({
    context,
    projectIndex,
    exposedFiles: closure.exposedFiles,
    target,
    newName: input.newName,
    ...(input.publicExportPolicy !== undefined
      ? { publicExportPolicy: input.publicExportPolicy }
      : {}),
    ...(input.publicApiEntryFiles !== undefined
      ? { publicApiEntryFiles: input.publicApiEntryFiles }
      : {}),
    ...(input.publicApiScope !== undefined ? { publicApiScope: input.publicApiScope } : {}),
  });
  if (blockedError !== null) return err(blockedError);

  return assemblePythonRenamePlan({
    context,
    resolved,
    newName: input.newName,
    edits: editsRes.value,
    impact,
  });
}

export async function planPythonRenameSymbol(
  runtime: TreeSitterRuntime,
  input: PlanRenameSymbolInput,
): Promise<Result<RenameSymbolTransformPlan, RefactoringError>> {
  const nameErr = validatePythonNewIdentifierName(input.newName, input.symbolId);
  if (nameErr !== null) return err(nameErr);

  const parsedId = parseSymbolId(input.symbolId);
  if (!parsedId.ok) {
    return err({
      code: "INVALID_SYMBOL_ID",
      message: parsedId.error.message,
      evidence: { symbolId: input.symbolId },
    });
  }

  const boundaryRes = createWorkspaceBoundary(input.workspaceRoot);
  if (!boundaryRes.ok) {
    return err({
      code: boundaryRes.error.code === "SYMLINK_ESCAPE" ? "SYMLINK_ESCAPE" : "WORKSPACE_INVALID",
      message: boundaryRes.error.message,
      evidence: { symbolId: input.symbolId },
    });
  }

  const unitRes = resolvePythonProjectUnit(boundaryRes.value, input, parsedId.value.file);
  if (!unitRes.ok) return unitRes;

  const contextRes = await openPythonProjectContext({
    workspaceRootAbs: boundaryRes.value.canonicalRoot,
    projectUnit: unitRes.value,
    runtime,
  });
  if (!contextRes.ok) {
    return err({
      code: contextRes.error.code === "SYMLINK_ESCAPE" ? "SYMLINK_ESCAPE" : "WORKSPACE_INVALID",
      message: contextRes.error.message,
      evidence: { symbolId: input.symbolId, file: parsedId.value.file },
    });
  }

  const context = contextRes.value;
  try {
    return planRenameInsideContext(context, input, parsedId.value.file, parsedId.value.raw);
  } finally {
    context.dispose();
  }
}
