import fs from "node:fs";
import {
  computeContentFingerprint,
  defaultWorkspaceFileWriter,
  readFileFingerprintInsideBoundary,
} from "../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { openManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import { verifyWrittenTypeScriptSyntax } from "../../platform/ts-project/syntaxVerifier.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  AppliedFileSummary,
  ApplyTransformPlanInput,
  PlanMoveSymbolInput,
  RefactoringError,
  RefactoringFileWriter,
  TransformPlan,
  TransformReceipt,
} from "./domain/refactoringTypes.js";
import { computeRewrittenFilesInMemory } from "./importRewriter.js";
import type { RewrittenFileOutput } from "./importRewriter.js";
import { buildMoveSymbolPlan, computeTransformPlanFingerprint } from "./movePlanner.js";
import { checkMoveSymbolSupport } from "./supportChecker.js";

function verifyPlanFingerprintIntegrity(plan: TransformPlan): RefactoringError | null {
  const expected = computeTransformPlanFingerprint(plan);
  if (expected !== plan.planFingerprint) {
    return {
      code: "STALE_PLAN_FINGERPRINT",
      message: "TransformPlan fingerprint does not match its payload.",
      evidence: { symbolId: plan.symbolId, file: plan.sourceFile },
    };
  }
  return null;
}

function verifyDiskFingerprintsMatchPlan(
  boundary: WorkspaceBoundary,
  plan: TransformPlan,
): RefactoringError | null {
  for (const [rawPath, expectedFingerprint] of Object.entries(plan.expectedFileFingerprints)) {
    const parsedPath = createWorkspacePath(rawPath);
    if (!parsedPath.ok) {
      return {
        code: "STALE_PLAN_FINGERPRINT",
        message: `Plan references invalid workspace path '${rawPath}'.`,
        evidence: { symbolId: plan.symbolId },
      };
    }
    const diskFingerprint = readFileFingerprintInsideBoundary(boundary, parsedPath.value);
    if (!diskFingerprint.ok) {
      return {
        code: "STALE_PLAN_FINGERPRINT",
        message: diskFingerprint.error.message,
        evidence: { symbolId: plan.symbolId, file: parsedPath.value },
      };
    }
    if (diskFingerprint.value !== expectedFingerprint) {
      return {
        code: "STALE_PLAN_FINGERPRINT",
        message: `File '${parsedPath.value}' changed on disk since TransformPlan was generated.`,
        evidence: { symbolId: plan.symbolId, file: parsedPath.value },
      };
    }
  }
  return null;
}

function computeAllRewritesInMemory(
  boundary: WorkspaceBoundary,
  plan: TransformPlan,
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
    const candidateResult = checkMoveSymbolSupport({
      managedProject,
      symbolId: plan.symbolId,
      targetPath: plan.targetFile,
      expectedSourceFingerprint: plan.sourceFingerprint,
    });
    if (!candidateResult.ok) {
      return candidateResult;
    }

    const beforeBytesByFile = new Map<WorkspacePath, number>();
    for (const change of plan.fileChanges) {
      const sf = managedProject.getSourceFile(change.file);
      beforeBytesByFile.set(
        change.file,
        sf !== null ? Buffer.byteLength(sf.getFullText(), "utf8") : 0,
      );
    }

    const rewrittenFiles = computeRewrittenFilesInMemory({
      managedProject,
      candidate: candidateResult.value,
      plan,
    });

    return ok({ rewrittenFiles, beforeBytesByFile, totalWorkspaceFilesBefore });
  } finally {
    managedProject.dispose();
  }
}

function writeAllFilesSafely(
  boundary: WorkspaceBoundary,
  plan: TransformPlan,
  rewrittenFiles: readonly RewrittenFileOutput[],
  customWriter: RefactoringFileWriter | undefined,
): Result<void, RefactoringError> {
  const writer: RefactoringFileWriter = customWriter ?? {
    writeFile: (workspacePath, content) =>
      defaultWorkspaceFileWriter.writeFile(boundary, workspacePath, content),
  };

  const writtenFilesBeforeFailure: WorkspacePath[] = [];
  for (const file of rewrittenFiles) {
    try {
      const writeResult = writer.writeFile(file.workspacePath, file.content);
      if (!writeResult.ok) {
        return err({
          code: "FS_WRITE_FAILED",
          message: `Failed to write '${file.workspacePath}': ${writeResult.error.message}`,
          evidence: {
            symbolId: plan.symbolId,
            file: file.workspacePath,
            writtenFilesBeforeFailure,
          },
        });
      }
      writtenFilesBeforeFailure.push(file.workspacePath);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "Unknown write error.";
      return err({
        code: "FS_WRITE_FAILED",
        message: `Unexpected write failure for '${file.workspacePath}': ${detail}`,
        evidence: {
          symbolId: plan.symbolId,
          file: file.workspacePath,
          writtenFilesBeforeFailure,
        },
      });
    }
  }

  return ok(undefined);
}

function readBackWrittenContents(
  boundary: WorkspaceBoundary,
  rewrittenFiles: readonly RewrittenFileOutput[],
  usedCustomWriter: boolean,
): Result<readonly RewrittenFileOutput[], RefactoringError> {
  const verifiedInputs: RewrittenFileOutput[] = [];
  for (const file of rewrittenFiles) {
    const absPathResult = boundary.toAbsolutePath(file.workspacePath);
    if (!absPathResult.ok) {
      return err({
        code: "FS_WRITE_FAILED",
        message: absPathResult.error.message,
        evidence: { file: file.workspacePath },
      });
    }
    if (fs.existsSync(absPathResult.value)) {
      const diskContent = fs.readFileSync(absPathResult.value, "utf8");
      verifiedInputs.push({ workspacePath: file.workspacePath, content: diskContent });
    } else if (usedCustomWriter) {
      verifiedInputs.push({ workspacePath: file.workspacePath, content: file.content });
    } else {
      return err({
        code: "FS_WRITE_FAILED",
        message: `Written file '${file.workspacePath}' was not found on disk during post-write verification.`,
        evidence: { file: file.workspacePath },
      });
    }
  }
  return ok(verifiedInputs);
}

export function planMoveSymbol(input: PlanMoveSymbolInput): Result<TransformPlan, RefactoringError> {
  const boundaryResult = createWorkspaceBoundary(input.workspaceRoot);
  if (!boundaryResult.ok) {
    return err({
      code: "WORKSPACE_INVALID",
      message: boundaryResult.error.message,
      evidence: { symbolId: input.symbolId },
    });
  }

  const projectOptions =
    input.tsconfigPath !== undefined
      ? { boundary: boundaryResult.value, tsconfigPath: input.tsconfigPath }
      : { boundary: boundaryResult.value };
  const projectResult = openManagedTsProject(projectOptions);
  if (!projectResult.ok) {
    return err({
      code: "TS_PROJECT_ERROR",
      message: projectResult.error.message,
      evidence: { symbolId: input.symbolId },
    });
  }

  const managedProject = projectResult.value;
  try {
    const supportInput =
      input.expectedSourceFingerprint !== undefined
        ? {
            managedProject,
            symbolId: input.symbolId,
            targetPath: input.targetPath,
            expectedSourceFingerprint: input.expectedSourceFingerprint,
          }
        : {
            managedProject,
            symbolId: input.symbolId,
            targetPath: input.targetPath,
          };

    const candidateResult = checkMoveSymbolSupport(supportInput);
    if (!candidateResult.ok) {
      return candidateResult;
    }

    return buildMoveSymbolPlan({
      managedProject,
      candidate: candidateResult.value,
      preserveReExport: input.preserveReExport ?? true,
    });
  } finally {
    managedProject.dispose();
  }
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
  const rewriteResult = computeAllRewritesInMemory(boundary, plan);
  if (!rewriteResult.ok) {
    return rewriteResult;
  }
  const { rewrittenFiles, beforeBytesByFile, totalWorkspaceFilesBefore } = rewriteResult.value;

  // Phase 2: write all affected files via platform/fs (or injected writer).
  const writeResult = writeAllFilesSafely(boundary, plan, rewrittenFiles, input.fileWriter);
  if (!writeResult.ok) {
    return writeResult;
  }

  // Phase 3: read back written files and re-parse AST to verify syntax integrity.
  const readBackResult = readBackWrittenContents(
    boundary,
    rewrittenFiles,
    input.fileWriter !== undefined,
  );
  if (!readBackResult.ok) {
    return readBackResult;
  }

  const syntaxResult = verifyWrittenTypeScriptSyntax(readBackResult.value);
  if (!syntaxResult.ok) {
    return err({
      code: "POST_WRITE_PARSE_FAILED",
      message: `Post-write TypeScript syntax verification failed with ${syntaxResult.diagnostics.length} diagnostic(s).`,
      evidence: {
        symbolId: plan.symbolId,
        syntaxErrors: syntaxResult.diagnostics,
      },
    });
  }

  return ok(
    buildTransformReceipt(plan, readBackResult.value, beforeBytesByFile, totalWorkspaceFilesBefore),
  );
}
