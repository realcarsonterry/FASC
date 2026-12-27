import { createTreeReader } from "./gitTreeOps.js";
import { readCommitHistorySummaryImpl } from "./gitEvolutionOps.js";
import {
  getHeadStateImpl,
  getStatusImpl,
  isAncestorImpl,
  listBranchesImpl,
  listSubmodulesImpl,
  listWorktreesImpl,
  resolveRepoRootImpl,
} from "./gitReadOps.js";
import {
  addWorktreeImpl,
  commitImpl,
  deleteBranchImpl,
  mergeFastForwardOnlyImpl,
  pruneWorktreesImpl,
  removeWorktreeImpl,
  revertCommitImpl,
  stagePathsImpl,
} from "./gitWriteOps.js";
import type { GitClient, GitClientOptions, ResolvedGitClientOptions } from "./types.js";

export const DEFAULT_GIT_TIMEOUT_MS = 15_000;
export const DEFAULT_GIT_CLEANUP_TIMEOUT_MS = 60_000;
export const DEFAULT_GIT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export function createGitClient(clientOptions?: GitClientOptions): GitClient {
  const options: ResolvedGitClientOptions = {
    timeoutMs: clientOptions?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    cleanupTimeoutMs: clientOptions?.cleanupTimeoutMs ?? DEFAULT_GIT_CLEANUP_TIMEOUT_MS,
    maxOutputBytes: clientOptions?.maxOutputBytes ?? DEFAULT_GIT_MAX_OUTPUT_BYTES,
  };

  return {
    ...createTreeReader(options),
    resolveRepoRoot: (cwd, signal) => resolveRepoRootImpl(cwd, options, signal),
    getStatus: (cwd, signal) => getStatusImpl(cwd, options, signal),
    getHeadState: (cwd, signal) => getHeadStateImpl(cwd, options, signal),
    listWorktrees: (cwd, signal) => listWorktreesImpl(cwd, options, signal),
    listBranches: (cwd, pattern, signal) => listBranchesImpl(cwd, pattern, options, signal),
    listSubmodules: (cwd, signal) => listSubmodulesImpl(cwd, options, signal),
    isAncestor: (cwd, commitSha, ref, signal) => isAncestorImpl(cwd, commitSha, ref, options, signal),
    addWorktree: (params) => addWorktreeImpl(params, options),
    removeWorktree: (params) => removeWorktreeImpl(params, options),
    pruneWorktrees: (cwd, signal) => pruneWorktreesImpl(cwd, options, signal),
    stagePaths: (params) => stagePathsImpl(params, options),
    commit: (params) => commitImpl(params, options),
    mergeFastForwardOnly: (params) => mergeFastForwardOnlyImpl(params, options),
    deleteBranch: (params) => deleteBranchImpl(params, options),
    revertCommit: (params) => revertCommitImpl(params, options),
    readCommitHistorySummary: (repoRoot, historyOptions) =>
      readCommitHistorySummaryImpl(repoRoot, historyOptions, options),
  };
}
