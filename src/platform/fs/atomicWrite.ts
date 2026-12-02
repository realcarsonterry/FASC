import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { FsBoundaryError, WorkspaceBoundary } from "./workspaceBoundary.js";

export type AtomicWriteErrorCode =
  | "PATH_OUTSIDE_WORKSPACE"
  | "SYMLINK_ESCAPE"
  | "INVALID_WORKSPACE_PATH"
  | "FS_WRITE_ERROR";

export interface AtomicWriteError {
  readonly code: AtomicWriteErrorCode;
  readonly message: string;
}

export interface WorkspaceFileWriter {
  writeFile(
    boundary: WorkspaceBoundary,
    workspacePath: WorkspacePath,
    content: string,
  ): Result<void, AtomicWriteError>;
}

export function computeContentFingerprint(content: string): string {
  // Normalize CRLF -> LF so fingerprints stay consistent across Git worktree checkouts
  // when Windows core.autocrlf converts line endings without changing source semantics.
  const normalized = content.replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

function mapBoundaryError(error: FsBoundaryError): AtomicWriteError {
  if (error.code === "SYMLINK_ESCAPE") {
    return { code: "SYMLINK_ESCAPE", message: error.message };
  }
  if (error.code === "INVALID_WORKSPACE_PATH") {
    return { code: "INVALID_WORKSPACE_PATH", message: error.message };
  }
  return { code: "PATH_OUTSIDE_WORKSPACE", message: error.message };
}

function cleanupTempFile(tempPath: string): void {
  try {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
  } catch {
    // Best-effort cleanup must never mask the primary write error.
  }
}

function ensureParentDirInsideBoundary(
  boundary: WorkspaceBoundary,
  workspacePath: WorkspacePath,
): Result<string, AtomicWriteError> {
  const resolved = boundary.resolveInside(workspacePath);
  if (!resolved.ok) {
    return err(mapBoundaryError(resolved.error));
  }

  const parentDir = path.dirname(resolved.value.absolutePath);
  try {
    fs.mkdirSync(parentDir, { recursive: true });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown directory creation failure.";
    return err({
      code: "FS_WRITE_ERROR",
      message: `Failed to create parent directory for '${workspacePath}': ${detail}`,
    });
  }

  // Re-verify after directory creation to prevent symlink races.
  const verified = boundary.resolveInside(workspacePath);
  if (!verified.ok) {
    return err(mapBoundaryError(verified.error));
  }
  return ok(verified.value.absolutePath);
}

export function readFileFingerprintInsideBoundary(
  boundary: WorkspaceBoundary,
  workspacePath: WorkspacePath,
): Result<string | null, AtomicWriteError> {
  const resolved = boundary.resolveInside(workspacePath);
  if (!resolved.ok) {
    return err(mapBoundaryError(resolved.error));
  }
  const { absolutePath } = resolved.value;
  if (!fs.existsSync(absolutePath)) {
    return ok(null);
  }
  try {
    const content = fs.readFileSync(absolutePath, "utf8");
    return ok(computeContentFingerprint(content));
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown read failure.";
    return err({
      code: "FS_WRITE_ERROR",
      message: `Failed to read '${workspacePath}': ${detail}`,
    });
  }
}

export function writeFileAtomicallyInsideBoundary(
  boundary: WorkspaceBoundary,
  workspacePath: WorkspacePath,
  content: string,
): Result<void, AtomicWriteError> {
  const targetResult = ensureParentDirInsideBoundary(boundary, workspacePath);
  if (!targetResult.ok) {
    return targetResult;
  }

  const targetAbsolutePath = targetResult.value;
  const parentDir = path.dirname(targetAbsolutePath);
  const baseName = path.basename(targetAbsolutePath);
  const nonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(parentDir, `.${baseName}.${nonce}.refact-tmp`);

  try {
    fs.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
    fs.renameSync(tempPath, targetAbsolutePath);
    return ok(undefined);
  } catch (error: unknown) {
    cleanupTempFile(tempPath);
    const detail = error instanceof Error ? error.message : "Unknown write failure.";
    return err({
      code: "FS_WRITE_ERROR",
      message: `Failed to atomically write '${workspacePath}': ${detail}`,
    });
  }
}

export const defaultWorkspaceFileWriter: WorkspaceFileWriter = {
  writeFile: writeFileAtomicallyInsideBoundary,
};
