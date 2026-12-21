import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { GitClient, GitCliError } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { SandboxError } from "./domain/transactionTypes.js";

export function mapRepoLookupError(error: GitCliError): SandboxError {
  if (error.code === "NOT_A_GIT_REPOSITORY") {
    return { code: "NOT_A_GIT_REPOSITORY", message: error.message };
  }
  return { code: "GIT_OPERATION_FAILED", message: error.message };
}

export function canonicalizePath(targetPath: string): string {
  try {
    return fs.realpathSync.native(path.resolve(targetPath));
  } catch {
    return path.resolve(targetPath);
  }
}

export interface CanonicalRepoIdentity {
  readonly topLevelDir: string;
  readonly gitCommonDir: string;
}

export async function resolveCanonicalRepoIdentity(
  gitClient: GitClient,
  workspacePath: string,
  signal?: AbortSignal,
): Promise<Result<CanonicalRepoIdentity, SandboxError>> {
  const boundaryResult = createWorkspaceBoundary(workspacePath);
  if (!boundaryResult.ok) {
    return err({ code: "INVALID_WORKSPACE", message: boundaryResult.error.message });
  }
  const repoRootResult = await gitClient.resolveRepoRoot(boundaryResult.value.canonicalRoot, signal);
  if (!repoRootResult.ok) {
    return err(mapRepoLookupError(repoRootResult.error));
  }
  return ok({
    topLevelDir: canonicalizePath(repoRootResult.value.topLevelDir),
    gitCommonDir: canonicalizePath(repoRootResult.value.gitCommonDir),
  });
}

export async function resolveCanonicalRepoRoot(
  gitClient: GitClient,
  workspacePath: string,
  signal?: AbortSignal,
): Promise<Result<string, SandboxError>> {
  const identityResult = await resolveCanonicalRepoIdentity(gitClient, workspacePath, signal);
  return identityResult.ok ? ok(identityResult.value.topLevelDir) : identityResult;
}

export async function verifyMainRepoReadyForBegin(
  gitClient: GitClient,
  canonicalRepoRoot: string,
  signal?: AbortSignal,
): Promise<Result<{ readonly branch: string; readonly sha: string }, SandboxError>> {
  const headResult = await gitClient.getHeadState(canonicalRepoRoot, signal);
  if (!headResult.ok) {
    return err(mapRepoLookupError(headResult.error));
  }
  if (headResult.value.detached) {
    return err({
      code: "DETACHED_HEAD_UNSUPPORTED",
      message: "Sandbox transactions require an attached branch; detached HEAD is unsupported.",
    });
  }

  const statusResult = await gitClient.getStatus(canonicalRepoRoot, signal);
  if (!statusResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: statusResult.error.message });
  }
  if (statusResult.value.length > 0) {
    return err({
      code: "DIRTY_WORKSPACE",
      message:
        "Main repository working tree is dirty; commit or clean changes before starting a transaction.",
      dirtyPaths: statusResult.value.map((entry) => entry.path),
    });
  }

  const submoduleResult = await gitClient.listSubmodules(canonicalRepoRoot, signal);
  if (!submoduleResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: submoduleResult.error.message });
  }
  const dirtySubmodules = submoduleResult.value
    .filter((sub) => sub.state !== "clean")
    .map((sub) => sub.path)
    .sort();
  if (dirtySubmodules.length > 0) {
    return err({
      code: "DIRTY_SUBMODULE",
      message: `Main repository contains dirty, uninitialized, or conflicted submodule(s): ${dirtySubmodules.join(", ")}.`,
      submodulePaths: dirtySubmodules,
    });
  }

  return ok({ branch: headResult.value.branch, sha: headResult.value.sha });
}
