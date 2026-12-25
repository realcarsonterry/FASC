import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { formatSymbolId, parseSymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { SUPPORTED_RENAME_SYMBOL_KINDS } from "../../contracts/public.js";
import type {
  PlanRenameSymbolInput,
  PlannedFileChange,
  PlannedRenameEdit,
  RefactoringError,
  RenameSymbolPlanPayload,
  RenameSymbolTransformPlan,
  SupportedRenameSymbolKind,
} from "../../contracts/public.js";
import type { GoBuildConditionsInput } from "../runtime/buildConstraints.js";
import { openGoProjectContext } from "../runtime/goProjectContext.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import { buildGoModuleIndex, getGoPackageKey } from "./goPackageIndex.js";
import type { GoModuleIndex, GoPackageScopeIndex, GoTopLevelDecl } from "./goPackageIndex.js";
import { bindGoRenameEdits } from "./goReferenceBinder.js";
import {
  checkPackageAndMethodConflicts,
  collectGoRenameScopeFiles,
  detectGoPublicApiImpact,
} from "./goRenamePublicApiCheck.js";
import type { GoPublicApiImpactResult } from "./goRenamePublicApiCheck.js";
import {
  checkBuildAndSyntaxSafety,
  checkDynamicAndDirectiveSafety,
  checkInterfaceAndEmbeddingSafety,
} from "./goRenameSafetyGuards.js";
import {
  computeGoRenamePlanFingerprint,
  resolveGoProjectUnit,
  validateGoNewIdentifierName,
} from "./goRenameValidation.js";

const GO_RENAME_KIND_SET: ReadonlySet<string> = new Set(SUPPORTED_RENAME_SYMBOL_KINDS);

function isSupportedGoRenameKind(kind: string): kind is SupportedRenameSymbolKind {
  return GO_RENAME_KIND_SET.has(kind);
}

function validateTargetDeclaration(
  sourceFile: ParsedGoFile,
  target: GoTopLevelDecl,
  newName: string,
): Result<SupportedRenameSymbolKind, RefactoringError> {
  if (target.isDuplicate) {
    return err({
      code: "UNSUPPORTED_DECLARATION_MERGING",
      message: `Duplicate Go declaration '${target.qualifiedName}' in '${target.file}' is not supported for native renameSymbol.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (!isSupportedGoRenameKind(target.kind)) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Go symbol kind '${target.kind}' is not supported for native renameSymbol.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.kind === "function" && target.shortName === "init") {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: "Go 'init' functions have special package initialization semantics and cannot be renamed.",
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }
  if (target.kind === "function" && target.shortName === "main" && sourceFile.packageName === "main") {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: "Go entrypoint 'main' in 'package main' cannot be renamed.",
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

interface ResolvedGoRenameTarget {
  readonly sourceFile: ParsedGoFile;
  readonly sourceFingerprint: string;
  readonly moduleIndex: GoModuleIndex;
  readonly target: GoTopLevelDecl;
  readonly symbolKind: SupportedRenameSymbolKind;
  readonly targetPkg: GoPackageScopeIndex;
}

function resolveValidatedTarget(
  context: GoProjectContext,
  input: PlanRenameSymbolInput,
  parsedSymbolFile: WorkspacePath,
  rawSymbolId: string,
): Result<ResolvedGoRenameTarget, RefactoringError> {
  if (context.buildSelection.unresolvedConditions.length > 0) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `BUILD_CONTEXT_UNRESOLVED: Go build participation cannot be statically confirmed for ${String(context.buildSelection.unresolvedPaths.length)} file(s); refusing native renameSymbol fail-closed (${context.buildSelection.unresolvedConditions.join("; ")}).`,
      evidence: { symbolId: input.symbolId, file: parsedSymbolFile },
    });
  }

  const sourceFile = context.fileByPath.get(parsedSymbolFile);
  if (sourceFile === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Go source file '${parsedSymbolFile}' is not part of active build selection in project '${context.projectUnit.projectId}'.`,
      evidence: { symbolId: input.symbolId, file: parsedSymbolFile },
    });
  }

  const sourceFingerprint = computeContentFingerprint(sourceFile.content);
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

  const moduleIndex = buildGoModuleIndex(context);
  const target = (moduleIndex.declsByFile.get(sourceFile.workspacePath) ?? []).find(
    (decl) => decl.symbolId === rawSymbolId,
  );
  if (target === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Symbol '${input.symbolId}' was not found in '${sourceFile.workspacePath}'.`,
      evidence: { symbolId: input.symbolId, file: sourceFile.workspacePath },
    });
  }

  const kindRes = validateTargetDeclaration(sourceFile, target, input.newName);
  if (!kindRes.ok) return kindRes;

  const targetPkg = moduleIndex.packageByKey.get(getGoPackageKey(sourceFile));
  if (targetPkg === undefined) {
    return err({
      code: "WORKSPACE_INVALID",
      message: `Package index unavailable for '${sourceFile.workspacePath}'.`,
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath },
    });
  }

  return ok({
    sourceFile,
    sourceFingerprint,
    moduleIndex,
    target,
    symbolKind: kindRes.value,
    targetPkg,
  });
}

function buildGoRenameFileChanges(
  context: GoProjectContext,
  sourceFile: ParsedGoFile,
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
    const file = context.fileByPath.get(consumerPath);
    const fingerprint = file !== undefined ? computeContentFingerprint(file.content) : null;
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

function assembleGoRenamePlan(params: {
  readonly context: GoProjectContext;
  readonly resolved: ResolvedGoRenameTarget;
  readonly newName: string;
  readonly edits: readonly PlannedRenameEdit[];
  readonly impact: GoPublicApiImpactResult;
}): Result<RenameSymbolTransformPlan, RefactoringError> {
  const { context, resolved, newName, edits, impact } = params;
  const { sourceFile, sourceFingerprint, target, symbolKind } = resolved;
  const newQualifiedName =
    target.kind === "method" && target.ownerName !== undefined
      ? `${target.ownerName}.${newName}`
      : newName;
  const newSymbolIdRes = formatSymbolId({
    file: sourceFile.workspacePath,
    kind: symbolKind,
    name: newQualifiedName,
  });
  if (!newSymbolIdRes.ok) {
    return err({
      code: "INVALID_NEW_NAME",
      message: newSymbolIdRes.error.message,
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath },
    });
  }

  const { fileChanges, expectedFileFingerprints } = buildGoRenameFileChanges(
    context,
    sourceFile,
    sourceFingerprint,
    edits,
  );
  const payload: RenameSymbolPlanPayload = {
    schemaVersion: "1.0",
    operation: "renameSymbol",
    tsconfigPath: context.config.manifestPath,
    projectConfigPath: context.config.manifestPath,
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
  return ok({ ...payload, planFingerprint: computeGoRenamePlanFingerprint(payload) });
}

function planRenameInsideContext(
  context: GoProjectContext,
  input: PlanRenameSymbolInput,
  parsedSymbolFile: WorkspacePath,
  rawSymbolId: string,
): Result<RenameSymbolTransformPlan, RefactoringError> {
  const resolvedRes = resolveValidatedTarget(context, input, parsedSymbolFile, rawSymbolId);
  if (!resolvedRes.ok) return resolvedRes;
  const resolved = resolvedRes.value;
  const { sourceFile, moduleIndex, target, targetPkg } = resolved;

  const { externalConsumerFiles, allScopeFiles } = collectGoRenameScopeFiles(
    context,
    moduleIndex,
    sourceFile,
    target,
  );

  const safetyError =
    checkBuildAndSyntaxSafety(context, allScopeFiles, target.symbolId, sourceFile.workspacePath) ??
    checkDynamicAndDirectiveSafety(context, moduleIndex, target, allScopeFiles) ??
    checkInterfaceAndEmbeddingSafety(moduleIndex, targetPkg, target, allScopeFiles) ??
    checkPackageAndMethodConflicts({
      moduleIndex,
      targetPkg,
      target,
      newName: input.newName,
      externalConsumerFiles,
    });
  if (safetyError !== null) return err(safetyError);

  const editsRes = bindGoRenameEdits({
    scopeFiles: allScopeFiles,
    targetFile: sourceFile,
    target,
    newName: input.newName,
    moduleIndex,
  });
  if (!editsRes.ok) return editsRes;

  const { impact, blockedError } = detectGoPublicApiImpact({
    sourceFile,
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

  return assembleGoRenamePlan({
    context,
    resolved,
    newName: input.newName,
    edits: editsRes.value,
    impact,
  });
}

export async function planGoRenameSymbol(
  runtime: TreeSitterRuntime,
  input: PlanRenameSymbolInput,
  buildConditions?: GoBuildConditionsInput,
): Promise<Result<RenameSymbolTransformPlan, RefactoringError>> {
  const nameErr = validateGoNewIdentifierName(input.newName, input.symbolId);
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
      code: "WORKSPACE_INVALID",
      message: boundaryRes.error.message,
      evidence: { symbolId: input.symbolId },
    });
  }

  const unitRes = resolveGoProjectUnit(boundaryRes.value, input, parsedId.value.file);
  if (!unitRes.ok) return unitRes;

  const contextRes = await openGoProjectContext(
    runtime,
    boundaryRes.value.canonicalRoot,
    unitRes.value,
    buildConditions,
  );
  if (!contextRes.ok) {
    return err({
      code: "WORKSPACE_INVALID",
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
