import fs from "node:fs";
import {
  defaultWorkspaceFileWriter,
  preserveLineEndings,
  readFileFingerprintInsideBoundary,
} from "../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { openManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import { verifyWrittenTypeScriptSyntax } from "../../platform/ts-project/syntaxVerifier.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  RefactoringError,
  RefactoringFileWriter,
  TransformPlan,
} from "./domain/refactoringTypes.js";
import type { RewrittenFileOutput } from "./importRewriter.js";
import { computeTransformPlanFingerprint } from "./movePlanner.js";
import { capturePreWriteSnapshots, rollbackWrittenFiles } from "./planLocalRollback.js";
import type { PreWriteFileSnapshot } from "./planLocalRollback.js";

export { capturePreWriteSnapshots, rollbackWrittenFiles };
export type { PreWriteFileSnapshot };

export function withManagedRefactoringProject<T>(
  input: {
    readonly workspaceRoot: string;
    readonly tsconfigPath?: WorkspacePath;
    readonly symbolId: string;
  },
  fn: (managedProject: ManagedTsProject) => Result<T, RefactoringError>,
): Result<T, RefactoringError> {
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
    return fn(managedProject);
  } finally {
    managedProject.dispose();
  }
}

export function verifyPlanFingerprintIntegrity(plan: TransformPlan): RefactoringError | null {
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

export function verifyDiskFingerprintsMatchPlan(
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

export function createRefactoringWriter(
  boundary: WorkspaceBoundary,
  customWriter: RefactoringFileWriter | undefined,
): RefactoringFileWriter {
  return (
    customWriter ?? {
      writeFile: (workspacePath, content) =>
        defaultWorkspaceFileWriter.writeFile(boundary, workspacePath, content),
    }
  );
}

function resolveContentForWrite(
  plan: TransformPlan,
  file: RewrittenFileOutput,
  snapshots: ReadonlyMap<WorkspacePath, PreWriteFileSnapshot>,
): string {
  if (plan.operation !== "moveSymbol") {
    return file.content;
  }
  const snapshot = snapshots.get(file.workspacePath);
  if (snapshot === undefined || !snapshot.existed || snapshot.originalContent === null) {
    return file.content;
  }
  return preserveLineEndings(file.content, snapshot.originalContent);
}

export function writeAllFilesSafely(
  boundary: WorkspaceBoundary,
  plan: TransformPlan,
  rewrittenFiles: readonly RewrittenFileOutput[],
  snapshots: ReadonlyMap<WorkspacePath, PreWriteFileSnapshot>,
  writer: RefactoringFileWriter,
): Result<void, RefactoringError> {
  const writtenFilesBeforeFailure: WorkspacePath[] = [];
  for (const file of rewrittenFiles) {
    try {
      const contentToWrite = resolveContentForWrite(plan, file, snapshots);
      const writeResult = writer.writeFile(file.workspacePath, contentToWrite);
      if (!writeResult.ok) {
        const rollbackWarnings = rollbackWrittenFiles(
          boundary,
          writtenFilesBeforeFailure,
          snapshots,
          writer,
        );
        return err({
          code: "FS_WRITE_FAILED",
          message: `Failed to write '${file.workspacePath}': ${writeResult.error.message}`,
          evidence: {
            symbolId: plan.symbolId,
            file: file.workspacePath,
            writtenFilesBeforeFailure,
            ...(rollbackWarnings.length > 0 ? { localRollbackWarnings: rollbackWarnings } : {}),
          },
        });
      }
      writtenFilesBeforeFailure.push(file.workspacePath);
    } catch (error: unknown) {
      const rollbackWarnings = rollbackWrittenFiles(
        boundary,
        writtenFilesBeforeFailure,
        snapshots,
        writer,
      );
      const detail = error instanceof Error ? error.message : "Unknown write error.";
      return err({
        code: "FS_WRITE_FAILED",
        message: `Unexpected write failure for '${file.workspacePath}': ${detail}`,
        evidence: {
          symbolId: plan.symbolId,
          file: file.workspacePath,
          writtenFilesBeforeFailure,
          ...(rollbackWarnings.length > 0 ? { localRollbackWarnings: rollbackWarnings } : {}),
        },
      });
    }
  }

  return ok(undefined);
}

export function readBackWrittenContents(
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

export function verifyWrittenFilesOrRollback(params: {
  readonly boundary: WorkspaceBoundary;
  readonly plan: TransformPlan;
  readonly rewrittenFiles: readonly RewrittenFileOutput[];
  readonly snapshots: ReadonlyMap<WorkspacePath, PreWriteFileSnapshot>;
  readonly writer: RefactoringFileWriter;
  readonly usedCustomWriter: boolean;
}): Result<readonly RewrittenFileOutput[], RefactoringError> {
  const { boundary, plan, rewrittenFiles, snapshots, writer, usedCustomWriter } = params;
  const writtenPaths = rewrittenFiles.map((file) => file.workspacePath);
  const readBackResult = readBackWrittenContents(boundary, rewrittenFiles, usedCustomWriter);
  if (!readBackResult.ok) {
    const rollbackWarnings = rollbackWrittenFiles(boundary, writtenPaths, snapshots, writer);
    return err({
      ...readBackResult.error,
      evidence: {
        ...readBackResult.error.evidence,
        symbolId: plan.symbolId,
        writtenFilesBeforeFailure: writtenPaths,
        ...(rollbackWarnings.length > 0 ? { localRollbackWarnings: rollbackWarnings } : {}),
      },
    });
  }

  const syntaxResult = verifyWrittenTypeScriptSyntax(readBackResult.value);
  if (!syntaxResult.ok) {
    const rollbackWarnings = rollbackWrittenFiles(boundary, writtenPaths, snapshots, writer);
    return err({
      code: "POST_WRITE_PARSE_FAILED",
      message: `Post-write TypeScript syntax verification failed with ${syntaxResult.diagnostics.length} diagnostic(s).`,
      evidence: {
        symbolId: plan.symbolId,
        syntaxErrors: syntaxResult.diagnostics,
        writtenFilesBeforeFailure: writtenPaths,
        ...(rollbackWarnings.length > 0 ? { localRollbackWarnings: rollbackWarnings } : {}),
      },
    });
  }

  return ok(readBackResult.value);
}
