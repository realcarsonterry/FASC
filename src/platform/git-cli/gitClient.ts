import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  classifyFailedGitOutput,
  execGitChecked,
  execGitRaw,
  isSafeGitRefName,
  validateStagePaths,
} from "./gitCommandRunner.js";
import { parseStatusPorcelainZ, parseWorktreeListPorcelain } from "./gitParsers.js";
import type {
  GitAddWorktreeParams,
  GitCliError,
  GitClient,
  GitClientOptions,
  GitCommitParams,
  GitDeleteBranchParams,
  GitHeadState,
  GitMergeFastForwardParams,
  GitRemoveWorktreeParams,
  GitRepoRootInfo,
  GitStagePathsParams,
  GitStatusEntry,
  GitWorktreeRecord,
} from "./types.js";

const DEFAULT_GIT_TIMEOUT_MS = 15_000;
const DEFAULT_GIT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

async function resolveRepoRootImpl(
  cwd: string,
  options: Required<GitClientOptions>,
  signal?: AbortSignal,
): Promise<Result<GitRepoRootInfo, GitCliError>> {
  const topLevel = await execGitChecked(cwd, ["rev-parse", "--show-toplevel"], options, signal);
  if (!topLevel.ok) {
    return topLevel;
  }
  const commonDir = await execGitChecked(cwd, ["rev-parse", "--git-common-dir"], options, signal);
  if (!commonDir.ok) {
    return commonDir;
  }
  const topLevelDir = path.resolve(topLevel.value.stdout.trim());
  const rawCommonDir = commonDir.value.stdout.trim();
  const gitCommonDir = path.isAbsolute(rawCommonDir)
    ? path.resolve(rawCommonDir)
    : path.resolve(cwd, rawCommonDir);
  return ok({ topLevelDir, gitCommonDir });
}

async function getStatusImpl(
  cwd: string,
  options: Required<GitClientOptions>,
  signal?: AbortSignal,
): Promise<Result<readonly GitStatusEntry[], GitCliError>> {
  const result = await execGitChecked(
    cwd,
    ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    options,
    signal,
  );
  return result.ok ? ok(parseStatusPorcelainZ(result.value.stdout)) : result;
}

async function getHeadStateImpl(
  cwd: string,
  options: Required<GitClientOptions>,
  signal?: AbortSignal,
): Promise<Result<GitHeadState, GitCliError>> {
  const shaResult = await execGitChecked(cwd, ["rev-parse", "--verify", "HEAD"], options, signal);
  if (!shaResult.ok) {
    return shaResult;
  }
  const sha = shaResult.value.stdout.trim();
  const branchRaw = await execGitRaw(
    cwd,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    options,
    signal,
  );
  if (!branchRaw.ok) {
    return branchRaw;
  }
  if (branchRaw.value.timedOut || branchRaw.value.aborted) {
    return err(classifyFailedGitOutput(branchRaw.value));
  }
  const branch = branchRaw.value.exitCode === 0 ? branchRaw.value.stdout.trim() : "";
  return branch.length > 0 ? ok({ detached: false, branch, sha }) : ok({ detached: true, sha });
}

async function listWorktreesImpl(
  cwd: string,
  options: Required<GitClientOptions>,
  signal?: AbortSignal,
): Promise<Result<readonly GitWorktreeRecord[], GitCliError>> {
  const result = await execGitChecked(cwd, ["worktree", "list", "--porcelain"], options, signal);
  return result.ok ? ok(parseWorktreeListPorcelain(result.value.stdout)) : result;
}

async function listBranchesImpl(
  cwd: string,
  pattern: string,
  options: Required<GitClientOptions>,
  signal?: AbortSignal,
): Promise<Result<readonly string[], GitCliError>> {
  if (!isSafeGitRefName(pattern)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid branch filter pattern." });
  }
  const result = await execGitChecked(
    cwd,
    ["for-each-ref", "--format=%(refname:short)", `refs/heads/${pattern}`],
    options,
    signal,
  );
  if (!result.ok) {
    return result;
  }
  const branches = result.value.stdout
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return ok(branches);
}

async function addWorktreeImpl(
  params: GitAddWorktreeParams,
  options: Required<GitClientOptions>,
): Promise<Result<void, GitCliError>> {
  if (!isSafeGitRefName(params.branchName) || !isSafeGitRefName(params.startPoint)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid branch name or start point." });
  }
  const result = await execGitChecked(
    params.cwd,
    ["worktree", "add", "-b", params.branchName, params.worktreePath, params.startPoint],
    options,
    params.signal,
  );
  return result.ok ? ok(undefined) : result;
}

async function removeWorktreeImpl(
  params: GitRemoveWorktreeParams,
  options: Required<GitClientOptions>,
): Promise<Result<void, GitCliError>> {
  const args = params.force
    ? ["worktree", "remove", "--force", params.worktreePath]
    : ["worktree", "remove", params.worktreePath];
  const result = await execGitChecked(params.cwd, args, options, params.signal);
  return result.ok ? ok(undefined) : result;
}

async function stagePathsImpl(
  params: GitStagePathsParams,
  options: Required<GitClientOptions>,
): Promise<Result<void, GitCliError>> {
  const validationError = validateStagePaths(params.relativePaths);
  if (validationError !== null) {
    return err(validationError);
  }
  const normalized = params.relativePaths.map((entry) => entry.replaceAll("\\", "/"));
  const result = await execGitChecked(
    params.cwd,
    ["add", "--", ...normalized],
    options,
    params.signal,
  );
  return result.ok ? ok(undefined) : result;
}

async function commitImpl(
  params: GitCommitParams,
  options: Required<GitClientOptions>,
): Promise<Result<{ readonly sha: string }, GitCliError>> {
  if (params.message.trim().length === 0) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Commit message must not be empty." });
  }
  const args: string[] = [];
  if (params.authorName !== undefined && params.authorName.trim().length > 0) {
    args.push("-c", `user.name=${params.authorName}`);
  }
  if (params.authorEmail !== undefined && params.authorEmail.trim().length > 0) {
    args.push("-c", `user.email=${params.authorEmail}`);
  }
  args.push("commit", "--no-verify", "-m", params.message);

  const commitResult = await execGitChecked(params.cwd, args, options, params.signal);
  if (!commitResult.ok) {
    return commitResult;
  }
  const shaResult = await execGitChecked(
    params.cwd,
    ["rev-parse", "--verify", "HEAD"],
    options,
    params.signal,
  );
  return shaResult.ok ? ok({ sha: shaResult.value.stdout.trim() }) : shaResult;
}

async function mergeFastForwardOnlyImpl(
  params: GitMergeFastForwardParams,
  options: Required<GitClientOptions>,
): Promise<Result<{ readonly headSha: string }, GitCliError>> {
  if (!isSafeGitRefName(params.sourceBranch)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid source branch name." });
  }
  const mergeResult = await execGitChecked(
    params.cwd,
    ["merge", "--ff-only", "--no-edit", params.sourceBranch],
    options,
    params.signal,
  );
  if (!mergeResult.ok) {
    return mergeResult;
  }
  const headResult = await execGitChecked(
    params.cwd,
    ["rev-parse", "--verify", "HEAD"],
    options,
    params.signal,
  );
  return headResult.ok ? ok({ headSha: headResult.value.stdout.trim() }) : headResult;
}

async function deleteBranchImpl(
  params: GitDeleteBranchParams,
  options: Required<GitClientOptions>,
): Promise<Result<void, GitCliError>> {
  if (!isSafeGitRefName(params.branchName)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid branch name." });
  }
  const flag = params.force ? "-D" : "-d";
  const result = await execGitChecked(
    params.cwd,
    ["branch", flag, params.branchName],
    options,
    params.signal,
  );
  return result.ok ? ok(undefined) : result;
}

export function createGitClient(clientOptions?: GitClientOptions): GitClient {
  const options: Required<GitClientOptions> = {
    timeoutMs: clientOptions?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxOutputBytes: clientOptions?.maxOutputBytes ?? DEFAULT_GIT_MAX_OUTPUT_BYTES,
  };

  return {
    resolveRepoRoot: (cwd, signal) => resolveRepoRootImpl(cwd, options, signal),
    getStatus: (cwd, signal) => getStatusImpl(cwd, options, signal),
    getHeadState: (cwd, signal) => getHeadStateImpl(cwd, options, signal),
    listWorktrees: (cwd, signal) => listWorktreesImpl(cwd, options, signal),
    listBranches: (cwd, pattern, signal) => listBranchesImpl(cwd, pattern, options, signal),
    addWorktree: (params) => addWorktreeImpl(params, options),
    removeWorktree: (params) => removeWorktreeImpl(params, options),
    stagePaths: (params) => stagePathsImpl(params, options),
    commit: (params) => commitImpl(params, options),
    mergeFastForwardOnly: (params) => mergeFastForwardOnlyImpl(params, options),
    deleteBranch: (params) => deleteBranchImpl(params, options),
  };
}
