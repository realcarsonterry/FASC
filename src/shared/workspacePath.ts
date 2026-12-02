import { err, ok } from "./result.js";
import type { Result } from "./result.js";

declare const workspacePathBrand: unique symbol;

export type WorkspacePath = string & {
  readonly [workspacePathBrand]: "WorkspacePath";
};

export type WorkspacePathErrorCode =
  | "EMPTY_PATH"
  | "NULL_BYTE_IN_PATH"
  | "ABSOLUTE_PATH_FORBIDDEN"
  | "PATH_TRAVERSAL_FORBIDDEN"
  | "INVALID_PATH_SEGMENT";

export interface WorkspacePathError {
  readonly code: WorkspacePathErrorCode;
  readonly message: string;
  readonly rawPath: string;
}

const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/;

function makePathError(
  code: WorkspacePathErrorCode,
  message: string,
  rawPath: string,
): WorkspacePathError {
  return { code, message, rawPath };
}

function isAbsoluteRawPath(rawPath: string): boolean {
  return (
    rawPath.startsWith("/") ||
    rawPath.startsWith("\\") ||
    WINDOWS_DRIVE_PREFIX.test(rawPath)
  );
}

function validateSegments(
  segments: readonly string[],
  rawPath: string,
): WorkspacePathError | null {
  for (const segment of segments) {
    if (segment === "..") {
      return makePathError(
        "PATH_TRAVERSAL_FORBIDDEN",
        "WorkspacePath must not contain '..' traversal segments.",
        rawPath,
      );
    }
    if (segment === "" || segment === ".") {
      return makePathError(
        "INVALID_PATH_SEGMENT",
        "WorkspacePath must not contain empty, trailing slash, or '.' segments.",
        rawPath,
      );
    }
  }
  return null;
}

export function createWorkspacePath(
  rawPath: string,
): Result<WorkspacePath, WorkspacePathError> {
  if (rawPath.length === 0) {
    return err(makePathError("EMPTY_PATH", "WorkspacePath must not be empty.", rawPath));
  }
  if (rawPath.includes("\0")) {
    return err(
      makePathError("NULL_BYTE_IN_PATH", "WorkspacePath must not contain null bytes.", rawPath),
    );
  }
  if (isAbsoluteRawPath(rawPath)) {
    return err(
      makePathError(
        "ABSOLUTE_PATH_FORBIDDEN",
        "WorkspacePath must be relative to the workspace root.",
        rawPath,
      ),
    );
  }

  const normalized = rawPath.replaceAll("\\", "/");
  const segmentError = validateSegments(normalized.split("/"), rawPath);
  if (segmentError !== null) {
    return err(segmentError);
  }

  return ok(normalized as WorkspacePath);
}

export function isWorkspacePath(value: unknown): value is WorkspacePath {
  return typeof value === "string" && createWorkspacePath(value).ok;
}

export function compareWorkspacePaths(left: WorkspacePath, right: WorkspacePath): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
