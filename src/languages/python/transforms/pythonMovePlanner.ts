import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { parseSymbolId } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  MoveSymbolPlanPayload,
  MoveSymbolTransformPlan,
  PlanMoveSymbolInput,
  RefactoringError,
} from "../../contracts/public.js";
import { openPythonProjectContext } from "../runtime/pythonProjectContext.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import { buildPythonTransformProjectIndex } from "./pythonModuleIndex.js";
import type { PythonFileIndex, PythonTopLevelDecl, PythonTransformProjectIndex } from "./pythonModuleIndex.js";
import { analyzePythonMovedFunctionDependencies } from "./pythonMoveDependencies.js";
import { computePythonMoveRewrites } from "./pythonMoveRewriter.js";
import { runPythonMoveSafetyGuards } from "./pythonMoveSafetyGuards.js";
import {
  buildPythonMoveFileChanges,
  computePythonMovePlanFingerprint,
  validatePythonMovableDeclaration,
  validatePythonMoveOptions,
  validatePythonMoveTargetPath,
} from "./pythonMoveValidation.js";
import type { PythonRewrittenFile } from "./pythonRenameFileIo.js";
import { resolvePythonProjectUnit } from "./pythonRenameValidation.js";

const FALLBACK_HINT = "(use verified_patch instead)";

export interface PythonMovePlanWithRewrites {
  readonly plan: MoveSymbolTransformPlan;
  readonly rewrittenFiles: readonly PythonRewrittenFile[];
  readonly totalProjectFiles: number;
}

function findExplicitConsumerFiles(
  projectIndex: PythonTransformProjectIndex,
  sourceFile: WorkspacePath,
  targetFile: WorkspacePath,
  symbolName: string,
): ReadonlySet<WorkspacePath> {
  const consumers = new Set<WorkspacePath>();
  for (const fileIndex of projectIndex.fileIndexByPath.values()) {
    const filePath = fileIndex.file.workspacePath;
    if (filePath === sourceFile || filePath === targetFile) continue;
    const importsTarget = fileIndex.imports.some(
      (imp) =>
        imp.isTopLevel &&
        imp.kind === "from_symbol" &&
        imp.targetFile === sourceFile &&
        imp.origName === symbolName,
    );
    if (importsTarget) consumers.add(filePath);
  }
  return consumers;
}

function loadValidatedSourceFile(
  context: PythonProjectContext,
  input: PlanMoveSymbolInput,
  parsedSymbolFile: WorkspacePath,
): Result<{ readonly sourceFile: ParsedPythonFile; readonly sourceFingerprint: string }, RefactoringError> {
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
  return ok({ sourceFile, sourceFingerprint });
}

function resolveMoveSourceAndDecl(params: {
  readonly context: PythonProjectContext;
  readonly input: PlanMoveSymbolInput;
  readonly parsedSymbolFile: WorkspacePath;
  readonly rawSymbolId: string;
}): Result<
  {
    readonly sourceFile: ParsedPythonFile;
    readonly sourceFingerprint: string;
    readonly projectIndex: PythonTransformProjectIndex;
    readonly sourceFileIndex: PythonFileIndex;
    readonly sourceDottedModule: string;
    readonly target: PythonTopLevelDecl;
  },
  RefactoringError
> {
  const { context, input, parsedSymbolFile, rawSymbolId } = params;
  const loaded = loadValidatedSourceFile(context, input, parsedSymbolFile);
  if (!loaded.ok) return loaded;
  const { sourceFile, sourceFingerprint } = loaded.value;

  const projectIndex = buildPythonTransformProjectIndex(context);
  const sourceFileIndex = projectIndex.fileIndexByPath.get(sourceFile.workspacePath);
  const target = sourceFileIndex?.decls.find((decl) => decl.symbolId === rawSymbolId);
  if (sourceFileIndex === undefined || target === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Symbol '${input.symbolId}' was not found in '${sourceFile.workspacePath}'.`,
      evidence: { symbolId: input.symbolId, file: sourceFile.workspacePath },
    });
  }
  if (sourceFileIndex.duplicateOrConditionalNames.has(target.shortName)) {
    return err({
      code: "UNSUPPORTED_DECLARATION_MERGING",
      message: `Symbol '${target.shortName}' is bound multiple times or conditionally in '${sourceFile.workspacePath}'; refusing native moveSymbol fail-closed ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    });
  }

  const declErr = validatePythonMovableDeclaration(target);
  if (declErr !== null) return err(declErr);

  const sourceDottedModule = projectIndex.moduleIndex.fileToModule.get(sourceFile.workspacePath);
  if (sourceDottedModule === undefined) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Source file '${sourceFile.workspacePath}' does not map to a statically importable Python module ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath },
    });
  }
  return ok({
    sourceFile,
    sourceFingerprint,
    projectIndex,
    sourceFileIndex,
    sourceDottedModule,
    target,
  });
}

function assemblePythonMovePlan(params: {
  readonly context: PythonProjectContext;
  readonly sourceFile: WorkspacePath;
  readonly sourceFingerprint: string;
  readonly targetFile: WorkspacePath;
  readonly targetExisted: boolean;
  readonly target: PythonTopLevelDecl;
  readonly effectivePreserveReExport: boolean;
  readonly sourceStillReferencesSymbol: boolean;
  readonly rewrittenFiles: readonly PythonRewrittenFile[];
  readonly importUpdates: MoveSymbolPlanPayload["importUpdates"];
  readonly sourceToTargetSpecifier: string;
}): PythonMovePlanWithRewrites {
  const {
    context,
    sourceFile,
    sourceFingerprint,
    targetFile,
    targetExisted,
    target,
    effectivePreserveReExport,
    sourceStillReferencesSymbol,
    rewrittenFiles,
    importUpdates,
    sourceToTargetSpecifier,
  } = params;
  const { fileChanges, expectedFileFingerprints } = buildPythonMoveFileChanges({
    sourceFile,
    targetFile,
    targetExisted,
    rewrittenFiles,
  });
  const manifestPath = context.config.manifestPath ?? sourceFile;
  const payload: MoveSymbolPlanPayload = {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    tsconfigPath: manifestPath,
    projectConfigPath: manifestPath,
    symbolId: target.symbolId,
    symbolName: target.qualifiedName,
    symbolKind: "function",
    isTypeOnlySymbol: false,
    wasExported: target.isExported,
    preserveReExport: effectivePreserveReExport,
    sourceStillReferencesSymbol,
    sourceFile,
    targetFile,
    targetExisted,
    sourceFingerprint,
    expectedFileFingerprints,
    importExtensionStyle: "extensionless",
    reExport: effectivePreserveReExport
      ? {
          file: sourceFile,
          targetSpecifier: sourceToTargetSpecifier,
          symbolName: target.shortName,
          isTypeOnly: false,
        }
      : null,
    importUpdates,
    fileChanges,
  };
  return {
    plan: { ...payload, planFingerprint: computePythonMovePlanFingerprint(payload) },
    rewrittenFiles,
    totalProjectFiles: context.files.length,
  };
}

function planMoveInsideContext(
  context: PythonProjectContext,
  input: PlanMoveSymbolInput,
  parsedSymbolFile: WorkspacePath,
  rawSymbolId: string,
): Result<PythonMovePlanWithRewrites, RefactoringError> {
  const sourceRes = resolveMoveSourceAndDecl({ context, input, parsedSymbolFile, rawSymbolId });
  if (!sourceRes.ok) return sourceRes;
  const { sourceFile, sourceFingerprint, projectIndex, sourceFileIndex, sourceDottedModule, target } =
    sourceRes.value;

  const targetRes = validatePythonMoveTargetPath({
    context,
    sourceFile,
    rawTargetPath: input.targetPath,
    symbolId: input.symbolId,
  });
  if (!targetRes.ok) return targetRes;
  const { targetFile, targetDottedModule, targetExisted } = targetRes.value;

  const depsRes = analyzePythonMovedFunctionDependencies(sourceFileIndex, target);
  if (!depsRes.ok) return depsRes;
  const deps = depsRes.value;

  const effectivePreserveReExport = (input.preserveReExport ?? true) && target.isExported;
  const updatedConsumerFiles = findExplicitConsumerFiles(
    projectIndex,
    sourceFile.workspacePath,
    targetFile,
    target.shortName,
  );

  const safetyErr = runPythonMoveSafetyGuards({
    context,
    projectIndex,
    sourceFileIndex,
    targetFile,
    target,
    deps,
    effectivePreserveReExport,
    updatedConsumerFiles,
  });
  if (safetyErr !== null) return err(safetyErr);

  const rewriteRes = computePythonMoveRewrites({
    projectIndex,
    sourceFile,
    sourceFileIndex,
    sourceDottedModule,
    targetFile,
    targetDottedModule,
    target,
    deps,
    effectivePreserveReExport,
  });
  if (!rewriteRes.ok) return rewriteRes;

  return ok(
    assemblePythonMovePlan({
      context,
      sourceFile: sourceFile.workspacePath,
      sourceFingerprint,
      targetFile,
      targetExisted,
      target,
      effectivePreserveReExport,
      sourceStillReferencesSymbol: deps.sourceStillReferencesSymbol,
      rewrittenFiles: rewriteRes.value.rewrittenFiles,
      importUpdates: rewriteRes.value.importUpdates,
      sourceToTargetSpecifier: rewriteRes.value.sourceToTargetSpecifier,
    }),
  );
}

export async function planPythonMoveWithRewrites(
  runtime: TreeSitterRuntime,
  input: PlanMoveSymbolInput,
): Promise<Result<PythonMovePlanWithRewrites, RefactoringError>> {
  const optErr = validatePythonMoveOptions(input);
  if (optErr !== null) return err(optErr);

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
    return planMoveInsideContext(context, input, parsedId.value.file, parsedId.value.raw);
  } finally {
    context.dispose();
  }
}

export async function planPythonMoveSymbol(
  runtime: TreeSitterRuntime,
  input: PlanMoveSymbolInput,
): Promise<Result<MoveSymbolTransformPlan, RefactoringError>> {
  const planned = await planPythonMoveWithRewrites(runtime, input);
  return planned.ok ? ok(planned.value.plan) : planned;
}
