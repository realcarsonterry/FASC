import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { parseSymbolId } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  MoveSymbolPlanPayload,
  MoveSymbolTransformPlan,
  PlanMoveSymbolInput,
  PlannedFileChange,
  RefactoringError,
} from "../../contracts/public.js";
import type { GoBuildConditionsInput } from "../runtime/buildConstraints.js";
import { openGoProjectContext } from "../runtime/goProjectContext.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";
import { extractGoFunctionBlock } from "./goMoveFunctionBlock.js";
import { collectGoSubtreeReferences } from "./goMoveImportAnalysis.js";
import { rewriteGoSourceFileForMove, rewriteGoTargetFileForMove } from "./goMoveRewriter.js";
import {
  checkGoMovePackageSafety,
  checkGoMoveTargetConflicts,
  validateGoMovableFunction,
} from "./goMoveSafetyGuards.js";
import {
  checkGoMoveBuildConstraintsCompatibility,
  computeGoMovePlanFingerprint,
  validateGoMoveTargetPath,
} from "./goMoveValidation.js";
import { buildGoModuleIndex, getGoPackageKey } from "./goPackageIndex.js";
import type { GoRewrittenFile } from "./goRenameFileIo.js";
import { resolveGoProjectUnit } from "./goRenameValidation.js";

export interface ComputedGoMoveResult {
  readonly plan: MoveSymbolTransformPlan;
  readonly rewrites: readonly GoRewrittenFile[];
}

function rejectUnsupportedMoveOptions(input: PlanMoveSymbolInput): RefactoringError | null {
  if (input.closure?.includePrivateDependencies === true) {
    return {
      code: "TRANSFORM_UNSUPPORTED",
      message:
        "Go native 'moveSymbol' does not support private dependency closures; same-package helpers are already shared across package files.",
      evidence: { symbolId: input.symbolId },
    };
  }
  if (input.allowPlainClass === true) {
    return {
      code: "TRANSFORM_UNSUPPORTED",
      message:
        "Go native 'moveSymbol' only supports standalone top-level functions; 'allowPlainClass' is not applicable to Go.",
      evidence: { symbolId: input.symbolId },
    };
  }
  return null;
}

function buildMovePlanPayload(params: {
  readonly context: GoProjectContext;
  readonly sourceFile: ParsedGoFile;
  readonly targetPath: WorkspacePath;
  readonly targetFile: ParsedGoFile | undefined;
  readonly sourceFingerprint: string;
  readonly symbolId: MoveSymbolPlanPayload["symbolId"];
  readonly symbolName: string;
  readonly wasExported: boolean;
  readonly sourceStillReferencesSymbol: boolean;
}): MoveSymbolTransformPlan {
  const {
    context,
    sourceFile,
    targetPath,
    targetFile,
    sourceFingerprint,
    symbolId,
    symbolName,
    wasExported,
    sourceStillReferencesSymbol,
  } = params;
  const targetFingerprint =
    targetFile !== undefined ? computeContentFingerprint(targetFile.content) : null;
  const expectedFileFingerprints: Record<string, string | null> = {
    [sourceFile.workspacePath]: sourceFingerprint,
    [targetPath]: targetFingerprint,
  };
  const fileChanges: readonly PlannedFileChange[] = [
    {
      file: sourceFile.workspacePath,
      action: "modify",
      role: "source",
      expectedBeforeFingerprint: sourceFingerprint,
    },
    {
      file: targetPath,
      action: targetFile !== undefined ? "modify" : "create",
      role: "target",
      expectedBeforeFingerprint: targetFingerprint,
    },
  ];
  const payload: MoveSymbolPlanPayload = {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    tsconfigPath: context.config.manifestPath,
    projectConfigPath: context.config.manifestPath,
    symbolId,
    symbolName,
    symbolKind: "function",
    isTypeOnlySymbol: false,
    wasExported,
    preserveReExport: false,
    sourceStillReferencesSymbol,
    sourceFile: sourceFile.workspacePath,
    targetFile: targetPath,
    targetExisted: targetFile !== undefined,
    sourceFingerprint,
    expectedFileFingerprints,
    importExtensionStyle: "extensionless",
    reExport: null,
    importUpdates: [],
    fileChanges,
  };
  return { ...payload, planFingerprint: computeGoMovePlanFingerprint(payload) };
}

interface ValidatedGoMoveContext {
  readonly sourceFile: ParsedGoFile;
  readonly sourceFingerprint: string;
  readonly targetPath: WorkspacePath;
  readonly targetFile: ParsedGoFile | undefined;
  readonly moduleIndex: ReturnType<typeof buildGoModuleIndex>;
  readonly targetPkg: NonNullable<ReturnType<ReturnType<typeof buildGoModuleIndex>["packageByKey"]["get"]>>;
  readonly target: NonNullable<ReturnType<ReturnType<typeof buildGoModuleIndex>["declsByFile"]["get"]>>[number];
}

function resolveActiveSourceGoFile(
  context: GoProjectContext,
  input: PlanMoveSymbolInput,
  parsedSymbolFile: WorkspacePath,
): Result<{ readonly sourceFile: ParsedGoFile; readonly sourceFingerprint: string }, RefactoringError> {
  if (context.buildSelection.unresolvedConditions.length > 0) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `BUILD_CONTEXT_UNRESOLVED: Go build participation cannot be statically confirmed for ${String(context.buildSelection.unresolvedPaths.length)} file(s); refusing native moveSymbol fail-closed (${context.buildSelection.unresolvedConditions.join("; ")}).`,
      evidence: { symbolId: input.symbolId, file: parsedSymbolFile },
    });
  }
  const sourceFile = context.fileByPath.get(parsedSymbolFile);
  if (sourceFile === undefined) {
    const decision = context.buildSelection.decisions.find((d) => d.workspacePath === parsedSymbolFile);
    if (decision !== undefined && !decision.included) {
      return err({
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: `Source Go file '${parsedSymbolFile}' is excluded by current Go build constraints (${decision.reason}).`,
        evidence: { symbolId: input.symbolId, file: parsedSymbolFile },
      });
    }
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
  return ok({ sourceFile, sourceFingerprint });
}

function resolveValidatedGoMoveContext(
  boundary: WorkspaceBoundary,
  context: GoProjectContext,
  input: PlanMoveSymbolInput,
  parsedSymbolFile: WorkspacePath,
  rawSymbolId: string,
): Result<ValidatedGoMoveContext, RefactoringError> {
  const sourceRes = resolveActiveSourceGoFile(context, input, parsedSymbolFile);
  if (!sourceRes.ok) return sourceRes;
  const { sourceFile, sourceFingerprint } = sourceRes.value;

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

  const funcValid = validateGoMovableFunction(sourceFile, target);
  if (!funcValid.ok) return funcValid;

  const targetPathRes = validateGoMoveTargetPath(boundary, context, sourceFile, input.targetPath, target.symbolId);
  if (!targetPathRes.ok) return targetPathRes;
  const targetPath = targetPathRes.value;
  const targetFile = context.fileByPath.get(targetPath);

  const buildCompatErr = checkGoMoveBuildConstraintsCompatibility(context, sourceFile, targetPath, targetFile, target.symbolId);
  if (buildCompatErr !== null) return err(buildCompatErr);

  const targetPkg = moduleIndex.packageByKey.get(getGoPackageKey(sourceFile));
  if (targetPkg === undefined) {
    return err({
      code: "WORKSPACE_INVALID",
      message: `Package index unavailable for '${sourceFile.workspacePath}'.`,
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath },
    });
  }
  return ok({ sourceFile, sourceFingerprint, targetPath, targetFile, moduleIndex, targetPkg, target });
}

function computeGoMoveImportDelta(validated: ValidatedGoMoveContext) {
  const { sourceFile, moduleIndex, target } = validated;
  const sourceImports = moduleIndex.importsByFile.get(sourceFile.workspacePath) ?? [];
  const sourceImportLocalNames = new Set(
    sourceImports
      .map((imp) => imp.localName)
      .filter((name): name is string => name !== null && name.length > 0),
  );
  const movedRefs = collectGoSubtreeReferences(target.declNode, sourceImportLocalNames);
  const remainingRefs = collectGoSubtreeReferences(sourceFile.tree.rootNode, sourceImportLocalNames, target.declNode);
  const neededImports = sourceImports.filter(
    (imp) => imp.localName !== null && movedRefs.usedImportLocalNames.has(imp.localName),
  );
  const unusedImports = neededImports.filter(
    (imp) => imp.localName !== null && !remainingRefs.usedImportLocalNames.has(imp.localName),
  );
  return { sourceImports, movedRefs, remainingRefs, neededImports, unusedImports };
}

function computeGoMoveInsideContext(
  boundary: WorkspaceBoundary,
  context: GoProjectContext,
  input: PlanMoveSymbolInput,
  parsedSymbolFile: WorkspacePath,
  rawSymbolId: string,
): Result<ComputedGoMoveResult, RefactoringError> {
  const resolvedRes = resolveValidatedGoMoveContext(boundary, context, input, parsedSymbolFile, rawSymbolId);
  if (!resolvedRes.ok) return resolvedRes;
  const validated = resolvedRes.value;
  const { sourceFile, sourceFingerprint, targetPath, targetFile, moduleIndex, targetPkg, target } = validated;

  const pkgSafetyErr = checkGoMovePackageSafety({ context, moduleIndex, targetPkg, sourceFile, targetFile, target });
  if (pkgSafetyErr !== null) return err(pkgSafetyErr);

  const { sourceImports, movedRefs, remainingRefs, neededImports, unusedImports } =
    computeGoMoveImportDelta(validated);

  const targetConflictsRes = checkGoMoveTargetConflicts({
    targetPkg,
    moduleIndex,
    target,
    targetFile,
    neededImports,
    freePackageIdentifiers: movedRefs.freePackageIdentifiers,
  });
  if (!targetConflictsRes.ok) return targetConflictsRes;

  const funcBlockRes = extractGoFunctionBlock(sourceFile, target);
  if (!funcBlockRes.ok) return funcBlockRes;

  const updatedSourceRes = rewriteGoSourceFileForMove({
    sourceFile,
    funcBlock: funcBlockRes.value,
    allSourceImports: sourceImports,
    unusedImports,
    symbolId: target.symbolId,
  });
  if (!updatedSourceRes.ok) return updatedSourceRes;

  const updatedTarget = rewriteGoTargetFileForMove({
    sourceFile,
    targetFile,
    funcBlock: funcBlockRes.value,
    importsToAdd: targetConflictsRes.value,
  });

  const plan = buildMovePlanPayload({
    context,
    sourceFile,
    targetPath,
    targetFile,
    sourceFingerprint,
    symbolId: target.symbolId,
    symbolName: target.shortName,
    wasExported: target.isExported,
    sourceStillReferencesSymbol: remainingRefs.freePackageIdentifiers.has(target.shortName),
  });

  return ok({
    plan,
    rewrites: [
      { workspacePath: sourceFile.workspacePath, originalContent: sourceFile.content, updatedContent: updatedSourceRes.value },
      { workspacePath: targetPath, originalContent: targetFile !== undefined ? targetFile.content : null, updatedContent: updatedTarget },
    ],
  });
}

export async function computeGoMovePlanAndRewrites(
  runtime: TreeSitterRuntime,
  input: PlanMoveSymbolInput,
  buildConditions?: GoBuildConditionsInput,
): Promise<Result<ComputedGoMoveResult, RefactoringError>> {
  const optionErr = rejectUnsupportedMoveOptions(input);
  if (optionErr !== null) return err(optionErr);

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
    return computeGoMoveInsideContext(
      boundaryRes.value,
      context,
      input,
      parsedId.value.file,
      parsedId.value.raw,
    );
  } finally {
    context.dispose();
  }
}

export async function planGoMoveSymbol(
  runtime: TreeSitterRuntime,
  input: PlanMoveSymbolInput,
  buildConditions?: GoBuildConditionsInput,
): Promise<Result<MoveSymbolTransformPlan, RefactoringError>> {
  const computed = await computeGoMovePlanAndRewrites(runtime, input, buildConditions);
  return computed.ok ? ok(computed.value.plan) : computed;
}
