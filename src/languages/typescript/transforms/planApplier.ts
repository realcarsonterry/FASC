import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { openManagedTsProject } from "../runtime/managedTsProject.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  AppliedFileSummary,
  ApplyTransformPlanInput,
  ExtractFunctionTransformPlan,
  MoveSymbolTransformPlan,
  PlanExtractFunctionInput,
  PlanMoveSymbolInput,
  PlanRenameSymbolInput,
  RefactoringError,
  RenameSymbolTransformPlan,
  TransformPlan,
  TransformReceipt,
} from "../../contracts/public.js";
import { buildExtractFunctionPlan, computeExtractFunctionRewriteInMemory } from "./extractPlanner.js";
import { computeRewrittenFilesInMemory } from "./importRewriter.js";
import type { RewrittenFileOutput } from "./importRewriter.js";
import { buildMoveSymbolPlan } from "./movePlanner.js";
import {
  capturePreWriteSnapshots,
  createRefactoringWriter,
  verifyDiskFingerprintsMatchPlan,
  verifyPlanFingerprintIntegrity,
  verifyWrittenFilesOrRollback,
  withManagedRefactoringProject,
  writeAllFilesSafely,
} from "./planExecutionHelpers.js";
import { computeRenameRewritesInMemory } from "./renameApplier.js";
import { buildRenameSymbolPlan } from "./renamePlanner.js";
import { checkRenameSymbolSupport } from "./renameSupportChecker.js";
import { checkMoveSymbolSupport } from "./supportChecker.js";

function computePlanRewrites(
  managedProject: import("../runtime/managedTsProject.js").ManagedTsProject,
  plan: TransformPlan,
): Result<readonly RewrittenFileOutput[], RefactoringError> {
  if (plan.operation === "moveSymbol") {
    const candidateResult = checkMoveSymbolSupport({
      managedProject,
      symbolId: plan.symbolId,
      targetPath: plan.targetFile,
      expectedSourceFingerprint: plan.sourceFingerprint,
      ...(plan.closure !== undefined ? { closure: plan.closure } : {}),
      ...(plan.allowPlainClass !== undefined ? { allowPlainClass: plan.allowPlainClass } : {}),
    });
    if (!candidateResult.ok) return candidateResult;
    return computeRewrittenFilesInMemory({ managedProject, candidate: candidateResult.value, plan });
  }
  if (plan.operation === "extractFunction") {
    return computeExtractFunctionRewriteInMemory({ managedProject, plan });
  }
  return computeRenameRewritesInMemory({ managedProject, plan });
}

function computeAllRewritesInMemory(
  boundary: WorkspaceBoundary,
  plan: TransformPlan,
  readonlyDependencyLookupRoots: readonly string[] | undefined,
): Result<
  {
    readonly rewrittenFiles: readonly RewrittenFileOutput[];
    readonly beforeBytesByFile: ReadonlyMap<WorkspacePath, number>;
    readonly totalWorkspaceFilesBefore: number;
  },
  RefactoringError
> {
  const projectResult = openManagedTsProject({
    boundary,
    tsconfigPath: plan.tsconfigPath,
    ...(readonlyDependencyLookupRoots !== undefined ? { readonlyDependencyLookupRoots } : {}),
  });
  if (!projectResult.ok) {
    return err({
      code: "TS_PROJECT_ERROR",
      message: projectResult.error.message,
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    });
  }

  const managedProject = projectResult.value;
  try {
    const totalWorkspaceFilesBefore = managedProject.getWorkspaceSourceFiles().length;
    const beforeBytesByFile = new Map<WorkspacePath, number>();
    for (const change of plan.fileChanges) {
      const sf = managedProject.getSourceFile(change.file);
      beforeBytesByFile.set(
        change.file,
        sf !== null ? Buffer.byteLength(sf.getFullText(), "utf8") : 0,
      );
    }
    const rewrittenFiles = computePlanRewrites(managedProject, plan);
    if (!rewrittenFiles.ok) return rewrittenFiles;
    return ok({ rewrittenFiles: rewrittenFiles.value, beforeBytesByFile, totalWorkspaceFilesBefore });
  } finally {
    managedProject.dispose();
  }
}

export function planMoveSymbol(
  input: PlanMoveSymbolInput,
): Result<MoveSymbolTransformPlan, RefactoringError> {
  return withManagedRefactoringProject(
    {
      workspaceRoot: input.workspaceRoot,
      symbolId: input.symbolId,
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    (managedProject) => {
      const candidateResult = checkMoveSymbolSupport({
        managedProject,
        symbolId: input.symbolId,
        targetPath: input.targetPath,
        ...(input.expectedSourceFingerprint !== undefined
          ? { expectedSourceFingerprint: input.expectedSourceFingerprint }
          : {}),
        ...(input.closure !== undefined ? { closure: input.closure } : {}),
        ...(input.allowPlainClass !== undefined ? { allowPlainClass: input.allowPlainClass } : {}),
      });
      if (!candidateResult.ok) {
        return candidateResult;
      }

      return buildMoveSymbolPlan({
        managedProject,
        candidate: candidateResult.value,
        preserveReExport: input.preserveReExport ?? true,
      });
    },
  );
}

export function planRenameSymbol(
  input: PlanRenameSymbolInput,
): Result<RenameSymbolTransformPlan, RefactoringError> {
  return withManagedRefactoringProject(
    {
      workspaceRoot: input.workspaceRoot,
      symbolId: input.symbolId,
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    (managedProject) => {
      const candidateResult = checkRenameSymbolSupport({
        managedProject,
        symbolId: input.symbolId,
        newName: input.newName,
        ...(input.expectedSourceFingerprint !== undefined
          ? { expectedSourceFingerprint: input.expectedSourceFingerprint }
          : {}),
      });
      if (!candidateResult.ok) {
        return candidateResult;
      }

      return buildRenameSymbolPlan({
        managedProject,
        candidate: candidateResult.value,
        ...(input.publicExportPolicy !== undefined
          ? { publicExportPolicy: input.publicExportPolicy }
          : {}),
        ...(input.publicApiEntryFiles !== undefined
          ? { publicApiEntryFiles: input.publicApiEntryFiles }
          : {}),
        ...(input.publicApiScope !== undefined ? { publicApiScope: input.publicApiScope } : {}),
      });
    },
  );
}

export function planExtractFunction(
  input: PlanExtractFunctionInput,
): Result<ExtractFunctionTransformPlan, RefactoringError> {
  return withManagedRefactoringProject(
    {
      workspaceRoot: input.workspaceRoot,
      symbolId: input.symbolId,
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    (managedProject) =>
      buildExtractFunctionPlan({
        managedProject,
        symbolId: input.symbolId,
        ...(input.methodName !== undefined ? { methodName: input.methodName } : {}),
        newFunctionName: input.newFunctionName,
        startLine: input.startLine,
        endLine: input.endLine,
        ...(input.expectedSourceFingerprint !== undefined
          ? { expectedSourceFingerprint: input.expectedSourceFingerprint }
          : {}),
      }),
  );
}

function buildTransformReceipt(
  plan: TransformPlan,
  readBackFiles: readonly RewrittenFileOutput[],
  beforeBytesByFile: ReadonlyMap<WorkspacePath, number>,
  totalWorkspaceFilesBefore: number,
): TransformReceipt {
  const contentByPath = new Map(readBackFiles.map((f) => [f.workspacePath, f.content]));
  const appliedFiles: AppliedFileSummary[] = plan.fileChanges.map((change) => {
    const afterContent = contentByPath.get(change.file) ?? "";
    const afterBytes = Buffer.byteLength(afterContent, "utf8");
    const beforeBytes = beforeBytesByFile.get(change.file) ?? 0;
    return {
      path: change.file,
      action: change.action,
      role: change.role,
      beforeFingerprint: change.expectedBeforeFingerprint,
      afterFingerprint: computeContentFingerprint(afterContent),
      byteDelta: afterBytes - beforeBytes,
    };
  });

  const modifiedExistingCount = plan.fileChanges.filter((c) => c.action === "modify").length;
  const untouchedFilesCount = Math.max(0, totalWorkspaceFilesBefore - modifiedExistingCount);

  if (plan.operation === "moveSymbol") {
    return {
      schemaVersion: "1.0",
      operation: "moveSymbol",
      planFingerprint: plan.planFingerprint,
      symbolId: plan.symbolId,
      sourceFile: plan.sourceFile,
      targetFile: plan.targetFile,
      preserveReExport: plan.preserveReExport,
      appliedFiles,
      untouchedFilesCount,
      syntaxVerified: true,
    };
  }

  if (plan.operation === "extractFunction") {
    return {
      schemaVersion: "1.0",
      operation: "extractFunction",
      planFingerprint: plan.planFingerprint,
      symbolId: plan.symbolId,
      extractedSymbolId: plan.extractedSymbolId,
      newFunctionName: plan.newFunctionName,
      sourceFile: plan.sourceFile,
      startLine: plan.startLine,
      endLine: plan.endLine,
      parameterCount: plan.parameters.length,
      returnKind: plan.returnSpec.kind,
      appliedFiles,
      untouchedFilesCount,
      syntaxVerified: true,
    };
  }

  return {
    schemaVersion: "1.0",
    operation: "renameSymbol",
    planFingerprint: plan.planFingerprint,
    symbolId: plan.symbolId,
    newSymbolId: plan.newSymbolId,
    oldName: plan.symbolName,
    newName: plan.newName,
    sourceFile: plan.sourceFile,
    editCount: plan.edits.length,
    affectsPublicApi: plan.affectsPublicApi,
    appliedFiles,
    untouchedFilesCount,
    syntaxVerified: true,
  };
}

export function applyTransformPlan(
  input: ApplyTransformPlanInput,
): Result<TransformReceipt, RefactoringError> {
  const { plan } = input;
  const fingerprintErr = verifyPlanFingerprintIntegrity(plan);
  if (fingerprintErr !== null) {
    return err(fingerprintErr);
  }

  const boundaryResult = createWorkspaceBoundary(input.workspaceRoot);
  if (!boundaryResult.ok) {
    return err({
      code: "WORKSPACE_INVALID",
      message: boundaryResult.error.message,
      evidence: { symbolId: plan.symbolId },
    });
  }
  const boundary = boundaryResult.value;

  const diskErr = verifyDiskFingerprintsMatchPlan(boundary, plan);
  if (diskErr !== null) {
    return err(diskErr);
  }

  // Phase 1: compute ALL rewritten files strictly in memory before touching disk.
  const rewriteResult = computeAllRewritesInMemory(
    boundary,
    plan,
    input.readonlyDependencyLookupRoots,
  );
  if (!rewriteResult.ok) {
    return rewriteResult;
  }
  const { rewrittenFiles, beforeBytesByFile, totalWorkspaceFilesBefore } = rewriteResult.value;

  // Phase 2: snapshot pre-write disk state and write all affected files via platform/fs.
  const writer = createRefactoringWriter(boundary, input.fileWriter);
  const snapshotResult = capturePreWriteSnapshots(boundary, plan, rewrittenFiles);
  if (!snapshotResult.ok) {
    return snapshotResult;
  }
  const snapshots = snapshotResult.value;
  const writeResult = writeAllFilesSafely(boundary, plan, rewrittenFiles, snapshots, writer);
  if (!writeResult.ok) {
    return writeResult;
  }

  // Phase 3: read back written files, re-parse AST, and roll back locally on any failure.
  const verifiedResult = verifyWrittenFilesOrRollback({
    boundary,
    plan,
    rewrittenFiles,
    snapshots,
    writer,
    usedCustomWriter: input.fileWriter !== undefined,
  });
  if (!verifiedResult.ok) {
    return verifiedResult;
  }

  return ok(
    buildTransformReceipt(plan, verifiedResult.value, beforeBytesByFile, totalWorkspaceFilesBefore),
  );
}
