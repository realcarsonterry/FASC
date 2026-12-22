import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { retryFsAsync } from "./retryFs.js";
import type { RetryFsOptions } from "./retryFs.js";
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

export function detectLineEnding(content: string): "\r\n" | "\n" {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

export function preserveLineEndings(newContent: string, originalContent: string): string {
  const hasOriginalBom = originalContent.startsWith("\uFEFF");
  const cleanNew = newContent.startsWith("\uFEFF") ? newContent.slice(1) : newContent;
  const normalized = cleanNew.replace(/\r\n/g, "\n");
  const withEol =
    detectLineEnding(originalContent) === "\r\n"
      ? normalized.replace(/\n/g, "\r\n")
      : normalized;
  return hasOriginalBom ? `\uFEFF${withEol}` : withEol;
}

export function computeContentFingerprint(content: string): string {
  // Normalize UTF-8 BOM and CRLF -> LF so fingerprints stay consistent across
  // TypeScript/ts-morph source loading (which strips BOM) and Windows core.autocrlf.
  const withoutBom = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const normalized = withoutBom.replace(/\r\n/g, "\n");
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
  const tempPath = path.join(parentDir, `.${baseName}.${nonce}.fasc-tmp`);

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

async function cleanupTempFileAsync(tempPath: string): Promise<void> {
  try {
    await fs.promises.unlink(tempPath);
  } catch {
    // Best-effort cleanup must never mask the primary write error.
  }
}

export async function writeFileAtomicallyInsideBoundaryAsync(
  boundary: WorkspaceBoundary,
  workspacePath: WorkspacePath,
  content: string,
  retryOptions?: RetryFsOptions,
): Promise<Result<void, AtomicWriteError>> {
  const targetResult = ensureParentDirInsideBoundary(boundary, workspacePath);
  if (!targetResult.ok) {
    return targetResult;
  }

  const targetAbsolutePath = targetResult.value;
  const parentDir = path.dirname(targetAbsolutePath);
  const baseName = path.basename(targetAbsolutePath);
  const nonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(parentDir, `.${baseName}.${nonce}.fasc-tmp`);

  try {
    await fs.promises.writeFile(tempPath, content, { encoding: "utf8", flag: "wx" });
    await retryFsAsync(() => fs.promises.rename(tempPath, targetAbsolutePath), retryOptions);
    return ok(undefined);
  } catch (error: unknown) {
    await cleanupTempFileAsync(tempPath);
    const detail = error instanceof Error ? error.message : "Unknown write failure.";
    return err({
      code: "FS_WRITE_ERROR",
      message: `Failed to atomically write '${workspacePath}': ${detail}`,
    });
  }
}

export async function deleteFileInBoundary(
  boundary: WorkspaceBoundary,
  relativePath: WorkspacePath,
  retryOptions?: RetryFsOptions,
): Promise<Result<void, AtomicWriteError>> {
  const resolved = boundary.resolveInside(relativePath);
  if (!resolved.ok) {
    return err(mapBoundaryError(resolved.error));
  }
  const verified = boundary.resolveInside(resolved.value.workspacePath);
  if (!verified.ok) {
    return err(mapBoundaryError(verified.error));
  }
  try {
    await retryFsAsync(() => fs.promises.unlink(verified.value.absolutePath), retryOptions);
    return ok(undefined);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown delete failure.";
    return err({
      code: "FS_WRITE_ERROR",
      message: `Failed to delete '${relativePath}': ${detail}`,
    });
  }
}

function extractSafeFsErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return "FS_ERROR";
}

export function deleteFileInBoundarySync(
  boundary: WorkspaceBoundary,
  relativePath: WorkspacePath,
): Result<void, AtomicWriteError> {
  const resolved = boundary.resolveInside(relativePath);
  if (!resolved.ok) {
    return err(mapBoundaryError(resolved.error));
  }
  const verified = boundary.resolveInside(resolved.value.workspacePath);
  if (!verified.ok) {
    return err(mapBoundaryError(verified.error));
  }
  try {
    fs.unlinkSync(verified.value.absolutePath);
    return ok(undefined);
  } catch (error: unknown) {
    const errorCode = extractSafeFsErrorCode(error);
    return err({
      code: "FS_WRITE_ERROR",
      message: `Failed to delete '${relativePath}' [${errorCode}].`,
    });
  }
}

export const defaultWorkspaceFileWriter: WorkspaceFileWriter = {
  writeFile: writeFileAtomicallyInsideBoundary,
};
