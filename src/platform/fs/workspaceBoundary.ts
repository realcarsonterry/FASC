import fs from "node:fs";
import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export type FsBoundaryErrorCode =
  | "WORKSPACE_ROOT_NOT_FOUND"
  | "WORKSPACE_ROOT_NOT_DIRECTORY"
  | "PATH_OUTSIDE_WORKSPACE"
  | "SYMLINK_ESCAPE"
  | "INVALID_WORKSPACE_PATH"
  | "FS_IO_ERROR";

export interface FsBoundaryError {
  readonly code: FsBoundaryErrorCode;
  readonly message: string;
}

export interface ResolvedBoundaryPath {
  readonly absolutePath: string;
  readonly workspacePath: WorkspacePath;
}

export interface WorkspaceBoundary {
  readonly canonicalRoot: string;
  readonly rootName: string;
  resolveInside(targetPath: string): Result<ResolvedBoundaryPath, FsBoundaryError>;
  toAbsolutePath(relativePath: WorkspacePath): Result<string, FsBoundaryError>;
  toWorkspacePath(targetPath: string): Result<WorkspacePath, FsBoundaryError>;
}

function makeBoundaryError(code: FsBoundaryErrorCode, message: string): FsBoundaryError {
  return { code, message };
}

function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function realPathSafe(filePath: string): string {
  return fs.realpathSync.native(filePath);
}

function resolveRealPathOrAncestor(targetPath: string): string {
  const missingSegments: string[] = [];
  let current = path.resolve(targetPath);

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return current;
    }
    missingSegments.push(path.basename(current));
    current = parent;
  }

  const realAncestor = realPathSafe(current);
  if (missingSegments.length === 0) {
    return realAncestor;
  }
  return path.join(realAncestor, ...missingSegments.reverse());
}

function isRelativeContained(relativePath: string): boolean {
  if (relativePath === "") {
    return true;
  }
  if (path.isAbsolute(relativePath)) {
    return false;
  }
  return relativePath !== ".." && !relativePath.startsWith(`..${path.sep}`);
}

function isContainedInRoot(canonicalRoot: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(canonicalRoot);
  const resolvedCandidate = path.resolve(candidatePath);
  const directRelative = path.relative(resolvedRoot, resolvedCandidate);
  if (!isRelativeContained(directRelative)) {
    return false;
  }
  if (process.platform === "win32") {
    const lowerRelative = path.relative(
      resolvedRoot.toLowerCase(),
      resolvedCandidate.toLowerCase(),
    );
    return isRelativeContained(lowerRelative);
  }
  return true;
}

function toPosixWorkspacePath(
  canonicalRoot: string,
  realTarget: string,
): Result<WorkspacePath, FsBoundaryError> {
  const relativeNative = path.relative(canonicalRoot, realTarget);
  if (relativeNative === "") {
    return err(
      makeBoundaryError(
        "INVALID_WORKSPACE_PATH",
        "Path resolves to workspace root rather than a file or subdirectory.",
      ),
    );
  }
  const posixPath = relativeNative.split(path.sep).join("/");
  const parsed = createWorkspacePath(posixPath);
  if (!parsed.ok) {
    return err(makeBoundaryError("INVALID_WORKSPACE_PATH", parsed.error.message));
  }
  return ok(parsed.value);
}

function resolveTargetInside(
  canonicalRoot: string,
  resolvedRoot: string,
  targetPath: string,
): Result<ResolvedBoundaryPath, FsBoundaryError> {
  if (targetPath.length === 0 || targetPath.includes("\0")) {
    return err(
      makeBoundaryError("INVALID_WORKSPACE_PATH", "Target path must be non-empty without null bytes."),
    );
  }

  const targetIsAbsolute = path.isAbsolute(targetPath);
  const lexicalTarget = path.resolve(canonicalRoot, targetPath);
  const isLexicallyContained =
    isContainedInRoot(canonicalRoot, lexicalTarget) ||
    (targetIsAbsolute && isContainedInRoot(resolvedRoot, lexicalTarget));

  if (!targetIsAbsolute && !isLexicallyContained) {
    return err(
      makeBoundaryError("PATH_OUTSIDE_WORKSPACE", "Target path resolves outside the workspace boundary."),
    );
  }

  let realTarget: string;
  try {
    realTarget = resolveRealPathOrAncestor(lexicalTarget);
  } catch {
    return err(makeBoundaryError("FS_IO_ERROR", "Failed to resolve real filesystem path."));
  }

  if (!isContainedInRoot(canonicalRoot, realTarget)) {
    return err(
      isLexicallyContained
        ? makeBoundaryError("SYMLINK_ESCAPE", "Target path escapes the workspace boundary via symlink.")
        : makeBoundaryError("PATH_OUTSIDE_WORKSPACE", "Target path resolves outside the workspace boundary."),
    );
  }

  const workspacePath = toPosixWorkspacePath(canonicalRoot, realTarget);
  if (!workspacePath.ok) {
    return workspacePath;
  }
  return ok({ absolutePath: realTarget, workspacePath: workspacePath.value });
}

export function createWorkspaceBoundary(
  rawRootPath: string,
): Result<WorkspaceBoundary, FsBoundaryError> {
  if (rawRootPath.trim().length === 0 || rawRootPath.includes("\0")) {
    return err(makeBoundaryError("WORKSPACE_ROOT_NOT_FOUND", "Workspace root path is invalid."));
  }

  const resolvedRoot = path.resolve(rawRootPath);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolvedRoot);
  } catch (error: unknown) {
    const code = getNodeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return err(
        makeBoundaryError("WORKSPACE_ROOT_NOT_FOUND", "Workspace root directory does not exist."),
      );
    }
    return err(makeBoundaryError("FS_IO_ERROR", "Unable to inspect workspace root directory."));
  }

  if (!stats.isDirectory()) {
    return err(
      makeBoundaryError("WORKSPACE_ROOT_NOT_DIRECTORY", "Workspace root path is not a directory."),
    );
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = realPathSafe(resolvedRoot);
  } catch {
    return err(makeBoundaryError("FS_IO_ERROR", "Unable to canonicalize workspace root directory."));
  }

  const rootName = path.basename(canonicalRoot) || "workspace";

  return ok({
    canonicalRoot,
    rootName,
    resolveInside: (targetPath: string) =>
      resolveTargetInside(canonicalRoot, resolvedRoot, targetPath),
    toAbsolutePath: (relativePath: WorkspacePath) => {
      const resolved = resolveTargetInside(canonicalRoot, resolvedRoot, relativePath);
      return resolved.ok ? ok(resolved.value.absolutePath) : resolved;
    },
    toWorkspacePath: (targetPath: string) => {
      const resolved = resolveTargetInside(canonicalRoot, resolvedRoot, targetPath);
      return resolved.ok ? ok(resolved.value.workspacePath) : resolved;
    },
  });
}

export function isSameCanonicalPath(leftPath: string, rightPath: string): boolean {
  try {
    const left = realPathSafe(path.resolve(leftPath));
    const right = realPathSafe(path.resolve(rightPath));
    if (process.platform === "win32") {
      return left.toLowerCase() === right.toLowerCase();
    }
    return left === right;
  } catch {
    return false;
  }
}
