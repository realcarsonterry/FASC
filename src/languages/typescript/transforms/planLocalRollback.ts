import fs from "node:fs";
import { deleteFileInBoundarySync } from "../../../platform/fs/atomicWrite.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  RefactoringError,
  RefactoringFileWriter,
  TransformPlan,
} from "../../contracts/public.js";
import type { RewrittenFileOutput } from "./importRewriter.js";

export interface PreWriteFileSnapshot {
  readonly workspacePath: WorkspacePath;
  readonly existed: boolean;
  readonly originalContent: string | null;
}

function extractSafeErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return "UNKNOWN_ERROR";
}

export function capturePreWriteSnapshots(
  boundary: WorkspaceBoundary,
  plan: TransformPlan,
  rewrittenFiles: readonly RewrittenFileOutput[],
): Result<ReadonlyMap<WorkspacePath, PreWriteFileSnapshot>, RefactoringError> {
  const snapshots = new Map<WorkspacePath, PreWriteFileSnapshot>();
  for (const file of rewrittenFiles) {
    const resolved = boundary.toAbsolutePath(file.workspacePath);
    if (!resolved.ok) {
      return err({
        code: "FS_WRITE_FAILED",
        message: resolved.error.message,
        evidence: { symbolId: plan.symbolId, file: file.workspacePath },
      });
    }
    if (!fs.existsSync(resolved.value)) {
      snapshots.set(file.workspacePath, {
        workspacePath: file.workspacePath,
        existed: false,
        originalContent: null,
      });
      continue;
    }
    try {
      const originalContent = fs.readFileSync(resolved.value, "utf8");
      snapshots.set(file.workspacePath, {
        workspacePath: file.workspacePath,
        existed: true,
        originalContent,
      });
    } catch (error: unknown) {
      return err({
        code: "FS_WRITE_FAILED",
        message: `Failed to snapshot '${file.workspacePath}' [${extractSafeErrorCode(error)}].`,
        evidence: { symbolId: plan.symbolId, file: file.workspacePath },
      });
    }
  }
  return ok(snapshots);
}

export function rollbackWrittenFiles(
  boundary: WorkspaceBoundary,
  writtenPaths: readonly WorkspacePath[],
  snapshots: ReadonlyMap<WorkspacePath, PreWriteFileSnapshot>,
  writer: RefactoringFileWriter,
): readonly string[] {
  const warnings: string[] = [];
  for (const workspacePath of [...writtenPaths].reverse()) {
    const snapshot = snapshots.get(workspacePath);
    if (snapshot !== undefined && snapshot.existed && snapshot.originalContent !== null) {
      try {
        const restored = writer.writeFile(workspacePath, snapshot.originalContent);
        if (!restored.ok) {
          warnings.push(`Local rollback failed to restore '${workspacePath}' [${restored.error.code}].`);
        }
      } catch (error: unknown) {
        warnings.push(
          `Local rollback failed to restore '${workspacePath}' [${extractSafeErrorCode(error)}].`,
        );
      }
      continue;
    }

    const resolved = boundary.toAbsolutePath(workspacePath);
    if (!resolved.ok || !fs.existsSync(resolved.value)) {
      continue;
    }
    try {
      const deleted = deleteFileInBoundarySync(boundary, workspacePath);
      if (!deleted.ok) {
        warnings.push(
          `Local rollback failed to remove newly created '${workspacePath}' [${deleted.error.code}].`,
        );
      }
    } catch (error: unknown) {
      warnings.push(
        `Local rollback failed to remove newly created '${workspacePath}' [${extractSafeErrorCode(error)}].`,
      );
    }
  }
  return warnings;
}
