import fs from "node:fs";
import path from "node:path";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  PatchFileOperation,
  PatchFileOperationInput,
  PatchingError,
} from "./domain/patchTypes.js";

export interface ResolvedPatchOperation {
  readonly op: PatchFileOperation;
  readonly absolutePath: string;
}

function findDiskCaseConflict(
  boundary: WorkspaceBoundary,
  requestedPath: WorkspacePath,
  resolvedWorkspacePath: WorkspacePath,
): PatchingError | null {
  if (
    requestedPath !== resolvedWorkspacePath &&
    requestedPath.toLowerCase() === resolvedWorkspacePath.toLowerCase()
  ) {
    return {
      code: "CASE_CONFLICT_PATH",
      message: `Patch path '${requestedPath}' conflicts case-insensitively with existing path '${resolvedWorkspacePath}'.`,
      file: requestedPath,
      conflictingPath: resolvedWorkspacePath,
    };
  }

  const segments = requestedPath.split("/");
  let currentDir = boundary.canonicalRoot;
  const walked: string[] = [];

  for (const segment of segments) {
    if (!fs.existsSync(currentDir)) {
      break;
    }
    let entries: string[];
    try {
      entries = fs.readdirSync(currentDir);
    } catch {
      break;
    }
    const lowerSegment = segment.toLowerCase();
    const conflict = entries.find(
      (entry) => entry !== segment && entry.toLowerCase() === lowerSegment,
    );
    if (conflict !== undefined) {
      const conflictingRel = [...walked, conflict].join("/") as WorkspacePath;
      return {
        code: "CASE_CONFLICT_PATH",
        message: `Patch path '${requestedPath}' conflicts case-insensitively with existing path '${conflictingRel}'.`,
        file: requestedPath,
        conflictingPath: conflictingRel,
      };
    }
    walked.push(segment);
    currentDir = path.join(currentDir, segment);
  }

  return null;
}

function bindCanonicalOperationPath(
  rawOp: PatchFileOperationInput,
  canonicalPath: WorkspacePath,
): PatchFileOperation {
  switch (rawOp.kind) {
    case "create":
      return { kind: "create", path: canonicalPath, content: rawOp.content };
    case "replace_full":
      return {
        kind: "replace_full",
        path: canonicalPath,
        expectedBeforeFingerprint: rawOp.expectedBeforeFingerprint,
        content: rawOp.content,
      };
    case "edit_hunks":
      return {
        kind: "edit_hunks",
        path: canonicalPath,
        expectedBeforeFingerprint: rawOp.expectedBeforeFingerprint,
        hunks: rawOp.hunks,
      };
    case "delete":
      return {
        kind: "delete",
        path: canonicalPath,
        expectedBeforeFingerprint: rawOp.expectedBeforeFingerprint,
      };
  }
}

export function resolvePatchOperationsInsideBoundary(
  boundary: WorkspaceBoundary,
  rawOperations: readonly PatchFileOperationInput[],
): Result<readonly ResolvedPatchOperation[], PatchingError> {
  const resolvedOps: ResolvedPatchOperation[] = [];
  for (const rawOp of rawOperations) {
    const parsedRequested = createWorkspacePath(rawOp.path);
    const resolved = boundary.resolveInside(rawOp.path);
    if (!resolved.ok) {
      return err({
        code: "PATCH_PATH_OUTSIDE_WORKSPACE",
        message: `Patch path '${rawOp.path}' is invalid or outside workspace: ${resolved.error.message}`,
      });
    }

    const requestedPath = parsedRequested.ok ? parsedRequested.value : resolved.value.workspacePath;
    const caseConflict = findDiskCaseConflict(boundary, requestedPath, resolved.value.workspacePath);
    if (caseConflict !== null) {
      return err(caseConflict);
    }

    resolvedOps.push({
      op: bindCanonicalOperationPath(rawOp, resolved.value.workspacePath),
      absolutePath: resolved.value.absolutePath,
    });
  }
  return ok(resolvedOps);
}
