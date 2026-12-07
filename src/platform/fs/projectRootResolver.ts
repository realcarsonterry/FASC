import fs from "node:fs";
import { createProjectRootPath } from "../../shared/languageId.js";
import type { ProjectRootPath } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspaceBoundary } from "./workspaceBoundary.js";
import type { FsBoundaryError } from "./workspaceBoundary.js";

function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

/**
 * Resolves a project unit root path (`"."` or repository-relative POSIX path) inside a
 * workspace/worktree root, enforcing lexical boundary containment, symlink-escape rejection,
 * and directory verification.
 */
export function resolveProjectRoot(
  workspaceRootAbs: string,
  projectRootPath: ProjectRootPath,
): Result<string, FsBoundaryError> {
  const boundaryResult = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundaryResult.ok) {
    return boundaryResult;
  }
  const boundary = boundaryResult.value;

  if (projectRootPath === ".") {
    return ok(boundary.canonicalRoot);
  }

  const normalizedRoot = createProjectRootPath(projectRootPath);
  if (!normalizedRoot.ok) {
    return err({
      code:
        projectRootPath.includes("..") || projectRootPath.startsWith("/")
          ? "PATH_OUTSIDE_WORKSPACE"
          : "INVALID_WORKSPACE_PATH",
      message: normalizedRoot.error.message,
    });
  }

  const resolved = boundary.resolveInside(normalizedRoot.value);
  if (!resolved.ok) {
    return resolved;
  }

  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolved.value.absolutePath);
  } catch (error: unknown) {
    const code = getNodeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return err({
        code: "WORKSPACE_ROOT_NOT_FOUND",
        message: `Project root '${normalizedRoot.value}' does not exist inside workspace.`,
      });
    }
    return err({
      code: "FS_IO_ERROR",
      message: `Unable to inspect project root '${normalizedRoot.value}'.`,
    });
  }

  if (!stats.isDirectory()) {
    return err({
      code: "WORKSPACE_ROOT_NOT_DIRECTORY",
      message: `Project root '${normalizedRoot.value}' is not a directory.`,
    });
  }

  return ok(resolved.value.absolutePath);
}
