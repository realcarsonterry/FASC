import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  classifyFailedGitOutput,
  execGitChecked,
  execGitRaw,
  isSafeGitRefName,
} from "./gitCommandRunner.js";
import {
  parseStatusPorcelainZ,
  parseSubmoduleStatus,
  parseWorktreeListPorcelain,
  parseWorktreeListPorcelainZ,
} from "./gitParsers.js";
import type {
  GitCliError,
  GitHeadState,
  GitRepoRootInfo,
  GitStatusEntry,
  GitSubmoduleRecord,
  GitWorktreeRecord,
  ResolvedGitClientOptions,
} from "./types.js";

function isUnknownOptionError(output: { readonly stderr: string; readonly stdout: string }): boolean {
  const lower = `${output.stderr}\n${output.stdout}`.toLowerCase();
  return lower.includes("unknown switch") || lower.includes("unknown option") || lower.includes("usage: git worktree list");
}

export async function resolveRepoRootImpl(
  cwd: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<GitRepoRootInfo, GitCliError>> {
  const execOpts = { readOnly: true, ...(signal !== undefined ? { signal } : {}) };
  const topLevel = await execGitChecked(cwd, ["rev-parse", "--show-toplevel"], options, execOpts);
  if (!topLevel.ok) {
    return topLevel;
  }
  const commonDir = await execGitChecked(cwd, ["rev-parse", "--git-common-dir"], options, execOpts);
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

export async function getStatusImpl(
  cwd: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<readonly GitStatusEntry[], GitCliError>> {
  const result = await execGitChecked(
    cwd,
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    options,
    { readOnly: true, ...(signal !== undefined ? { signal } : {}) },
  );
  return result.ok ? ok(parseStatusPorcelainZ(result.value.stdout)) : result;
}

export async function getHeadStateImpl(
  cwd: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<GitHeadState, GitCliError>> {
  const execOpts = { readOnly: true, ...(signal !== undefined ? { signal } : {}) };
  const shaResult = await execGitChecked(cwd, ["rev-parse", "--verify", "HEAD"], options, execOpts);
  if (!shaResult.ok) {
    return shaResult;
  }
  const sha = shaResult.value.stdout.trim();
  const branchRaw = await execGitRaw(
    cwd,
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    options,
    execOpts,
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

export async function listWorktreesImpl(
  cwd: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<readonly GitWorktreeRecord[], GitCliError>> {
  const execOpts = { readOnly: true, ...(signal !== undefined ? { signal } : {}) };
  const zRaw = await execGitRaw(cwd, ["worktree", "list", "--porcelain", "-z"], options, execOpts);
  if (!zRaw.ok) {
    return zRaw;
  }
  if (!zRaw.value.timedOut && !zRaw.value.aborted && zRaw.value.exitCode === 0) {
    return ok(parseWorktreeListPorcelainZ(zRaw.value.stdout));
  }
  if (zRaw.value.timedOut || zRaw.value.aborted || !isUnknownOptionError(zRaw.value)) {
    return err(classifyFailedGitOutput(zRaw.value));
  }

  const fallback = await execGitChecked(cwd, ["worktree", "list", "--porcelain"], options, execOpts);
  return fallback.ok ? ok(parseWorktreeListPorcelain(fallback.value.stdout)) : fallback;
}

export async function listBranchesImpl(
  cwd: string,
  pattern: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<readonly string[], GitCliError>> {
  if (!isSafeGitRefName(pattern)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid branch filter pattern." });
  }
  const result = await execGitChecked(
    cwd,
    ["for-each-ref", "--format=%(refname:short)", `refs/heads/${pattern}`],
    options,
    { readOnly: true, ...(signal !== undefined ? { signal } : {}) },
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

export async function listSubmodulesImpl(
  cwd: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<readonly GitSubmoduleRecord[], GitCliError>> {
  const execOpts = { readOnly: true, ...(signal !== undefined ? { signal } : {}) };
  // Prefer Git's native C builtin 'submodule--helper status' to avoid spawning MSYS2 sh.exe on Windows.
  const helperRaw = await execGitRaw(
    cwd,
    ["submodule--helper", "status", "--recursive"],
    options,
    execOpts,
  );
  if (!helperRaw.ok) {
    return helperRaw;
  }
  if (!helperRaw.value.timedOut && !helperRaw.value.aborted && helperRaw.value.exitCode === 0) {
    return ok(parseSubmoduleStatus(helperRaw.value.stdout));
  }
  if (helperRaw.value.timedOut || helperRaw.value.aborted) {
    return err(classifyFailedGitOutput(helperRaw.value));
  }

  const fallback = await execGitChecked(
    cwd,
    ["submodule", "status", "--recursive"],
    options,
    execOpts,
  );
  return fallback.ok ? ok(parseSubmoduleStatus(fallback.value.stdout)) : fallback;
}

export async function isAncestorImpl(
  cwd: string,
  commitSha: string,
  ref: string,
  options: ResolvedGitClientOptions,
  signal?: AbortSignal,
): Promise<Result<boolean, GitCliError>> {
  if (!isSafeGitRefName(commitSha) || !isSafeGitRefName(ref)) {
    return err({ code: "INVALID_GIT_ARGUMENT", message: "Invalid commit SHA or target ref." });
  }
  const raw = await execGitRaw(
    cwd,
    ["merge-base", "--is-ancestor", commitSha, ref],
    options,
    { readOnly: true, ...(signal !== undefined ? { signal } : {}) },
  );
  if (!raw.ok) {
    return raw;
  }
  if (raw.value.timedOut || raw.value.aborted) {
    return err(classifyFailedGitOutput(raw.value));
  }
  if (raw.value.exitCode === 0) {
    return ok(true);
  }
  if (raw.value.exitCode === 1) {
    return ok(false);
  }
  const lower = `${raw.value.stderr}\n${raw.value.stdout}`.toLowerCase();
  if (lower.includes("not a valid commit") || lower.includes("not a valid object")) {
    return ok(false);
  }
  return err(classifyFailedGitOutput(raw.value));
}
