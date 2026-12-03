import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  classifyFailedGitOutput,
  execGitChecked,
  execGitRaw,
  isSafeGitRefName,
  validateStagePaths,
} from "./gitCommandRunner.js";
import type {
  GitAddWorktreeParams,
  GitCliError,
  GitCommitParams,
  GitCommitResult,
  GitDeleteBranchParams,
  GitMergeFastForwardParams,
  GitRemoveWorktreeParams,
  GitRevertCommitParams,
  GitRevertCommitResult,
  GitStagePathsParams,
  ResolvedGitClientOptions,
} from "./types.js";

export async function addWorktreeImpl(
  params: GitAddWorktreeParams,
  options: ResolvedGitClientOptions,
): Promise<Result<void, GitCliError>> {
  if (!isSafeGitRefName(params.branchName) || !isSafeGitRefName(params.startPoint)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid branch name or start point." });
  }
  const result = await execGitChecked(
    params.cwd,
    [
      "-c",
      "submodule.recurse=false",
      "worktree",
      "add",
      "-b",
      params.branchName,
      params.worktreePath,
      params.startPoint,
    ],
    options,
    params.signal !== undefined ? { signal: params.signal } : undefined,
  );
  return result.ok ? ok(undefined) : result;
}

export async function removeWorktreeImpl(
  params: GitRemoveWorktreeParams,
  options: ResolvedGitClientOptions,
): Promise<Result<void, GitCliError>> {
  const args = params.force
    ? ["worktree", "remove", "--force", params.worktreePath]
    : ["worktree", "remove", params.worktreePath];
  const result = await execGitChecked(params.cwd, args, options, {
    timeoutMs: params.timeoutMs ?? options.cleanupTimeoutMs,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
  });
  return result.ok ? ok(undefined) : result;
}

export async function stagePathsImpl(
  params: GitStagePathsParams,
  options: ResolvedGitClientOptions,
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
    params.signal !== undefined ? { signal: params.signal } : undefined,
  );
  return result.ok ? ok(undefined) : result;
}

export async function commitImpl(
  params: GitCommitParams,
  options: ResolvedGitClientOptions,
): Promise<Result<GitCommitResult, GitCliError>> {
  if (params.message.trim().length === 0) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Commit message must not be empty." });
  }
  const args: string[] = ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
  if (params.authorName !== undefined && params.authorName.trim().length > 0) {
    args.push("-c", `user.name=${params.authorName}`);
  }
  if (params.authorEmail !== undefined && params.authorEmail.trim().length > 0) {
    args.push("-c", `user.email=${params.authorEmail}`);
  }
  args.push("commit", "--no-verify", "-m", params.message);

  const commitResult = await execGitChecked(
    params.cwd,
    args,
    options,
    params.signal !== undefined ? { signal: params.signal } : undefined,
  );
  if (!commitResult.ok) {
    return commitResult;
  }
  const shaResult = await execGitChecked(
    params.cwd,
    ["rev-parse", "--verify", "HEAD"],
    options,
    { readOnly: true, ...(params.signal !== undefined ? { signal: params.signal } : {}) },
  );
  return shaResult.ok ? ok({ sha: shaResult.value.stdout.trim(), signed: false }) : shaResult;
}

export async function mergeFastForwardOnlyImpl(
  params: GitMergeFastForwardParams,
  options: ResolvedGitClientOptions,
): Promise<Result<{ readonly headSha: string }, GitCliError>> {
  if (!isSafeGitRefName(params.sourceBranch)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid source branch name." });
  }
  const mergeResult = await execGitChecked(
    params.cwd,
    ["merge", "--ff-only", "--no-edit", params.sourceBranch],
    options,
    params.signal !== undefined ? { signal: params.signal } : undefined,
  );
  if (!mergeResult.ok) {
    return mergeResult;
  }
  const headResult = await execGitChecked(
    params.cwd,
    ["rev-parse", "--verify", "HEAD"],
    options,
    { readOnly: true, ...(params.signal !== undefined ? { signal: params.signal } : {}) },
  );
  return headResult.ok ? ok({ headSha: headResult.value.stdout.trim() }) : headResult;
}

export async function deleteBranchImpl(
  params: GitDeleteBranchParams,
  options: ResolvedGitClientOptions,
): Promise<Result<void, GitCliError>> {
  if (!isSafeGitRefName(params.branchName)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid branch name." });
  }
  const flag = params.force ? "-D" : "-d";
  const result = await execGitChecked(
    params.cwd,
    ["branch", flag, params.branchName],
    options,
    params.signal !== undefined ? { signal: params.signal } : undefined,
  );
  return result.ok ? ok(undefined) : result;
}

export async function pruneWorktreesImpl(
  cwd: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<void, GitCliError>> {
  const result = await execGitChecked(
    cwd,
    ["worktree", "prune"],
    options,
    signal !== undefined ? { signal } : undefined,
  );
  return result.ok ? ok(undefined) : result;
}

function isRevertConflictOutput(stderr: string, stdout: string): boolean {
  const lower = `${stderr}\n${stdout}`.toLowerCase();
  return (
    lower.includes("conflict") ||
    lower.includes("could not revert") ||
    lower.includes("unmerged") ||
    lower.includes("after resolving the conflicts")
  );
}

function buildRevertArgs(params: GitRevertCommitParams): readonly string[] {
  const args: string[] = ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
  if (params.authorName !== undefined && params.authorName.trim().length > 0) {
    args.push("-c", `user.name=${params.authorName}`);
  }
  if (params.authorEmail !== undefined && params.authorEmail.trim().length > 0) {
    args.push("-c", `user.email=${params.authorEmail}`);
  }
  args.push("revert", "--no-edit", params.commitSha);
  return args;
}

export async function revertCommitImpl(
  params: GitRevertCommitParams,
  options: ResolvedGitClientOptions,
): Promise<Result<GitRevertCommitResult, GitCliError>> {
  if (!isSafeGitRefName(params.commitSha)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid commit SHA to revert." });
  }

  const raw = await execGitRaw(
    params.cwd,
    buildRevertArgs(params),
    options,
    params.signal !== undefined ? { signal: params.signal } : undefined,
  );
  if (!raw.ok) {
    return raw;
  }

  if (raw.value.timedOut || raw.value.aborted || raw.value.exitCode !== 0) {
    // Always abort any partial revert state so the user's working tree stays clean.
    await execGitRaw(params.cwd, ["revert", "--abort"], options);
    const conflictDetected =
      !raw.value.timedOut &&
      !raw.value.aborted &&
      isRevertConflictOutput(raw.value.stderr, raw.value.stdout);
    if (conflictDetected) {
      return err({
        code: "REVERT_CONFLICT",
        message:
          "Non-destructive git revert encountered a conflict and was automatically aborted; working tree remains clean.",
        exitCode: raw.value.exitCode,
      });
    }
    return err(classifyFailedGitOutput(raw.value));
  }

  const headRes = await execGitChecked(
    params.cwd,
    ["rev-parse", "--verify", "HEAD"],
    options,
    { readOnly: true, ...(params.signal !== undefined ? { signal: params.signal } : {}) },
  );
  return headRes.ok ? ok({ sha: headRes.value.stdout.trim(), signed: false }) : headRes;
}
