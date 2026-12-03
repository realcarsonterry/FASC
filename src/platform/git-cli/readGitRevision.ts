import { runProcess } from "../process/runProcess.js";
import { GIT_HARDENING_CONFIG_ARGS } from "./gitCommandRunner.js";

const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER_BYTES = 1024 * 1024;
const GIT_SAFE_ENV_OVERRIDES: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  LC_ALL: "C",
};

export type GitRevisionFailureReason =
  | "not_a_git_repository"
  | "git_unavailable"
  | "git_command_failed";

export type GitRevisionProbe =
  | {
      readonly ok: true;
      readonly commitHash: string;
      readonly dirty: boolean;
      readonly topLevelDir: string;
    }
  | {
      readonly ok: false;
      readonly reason: GitRevisionFailureReason;
    };

type GitRunResult =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly reason: GitRevisionFailureReason };

async function runGitProbeCommand(cwd: string, args: readonly string[]): Promise<GitRunResult> {
  const result = await runProcess({
    command: "git",
    args: [...GIT_HARDENING_CONFIG_ARGS, ...args],
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
    maxStdoutBytes: GIT_MAX_BUFFER_BYTES,
    maxStderrBytes: GIT_MAX_BUFFER_BYTES,
    envOverrides: GIT_SAFE_ENV_OVERRIDES,
  });

  if (!result.ok) {
    if (result.error.code === "SPAWN_FAILED" && result.error.systemCode === "ENOENT") {
      return { ok: false, reason: "git_unavailable" };
    }
    return { ok: false, reason: "git_command_failed" };
  }

  const output = result.value;
  if (output.timedOut || output.aborted) {
    return { ok: false, reason: "git_command_failed" };
  }
  if (output.exitCode !== 0) {
    if (
      output.exitCode === 128 ||
      output.stderr.toLowerCase().includes("not a git repository")
    ) {
      return { ok: false, reason: "not_a_git_repository" };
    }
    return { ok: false, reason: "git_command_failed" };
  }

  return { ok: true, stdout: output.stdout.trim() };
}

export async function readGitRevision(cwd: string): Promise<GitRevisionProbe> {
  const topLevel = await runGitProbeCommand(cwd, ["rev-parse", "--show-toplevel"]);
  if (!topLevel.ok) {
    return topLevel;
  }

  const commitHash = await runGitProbeCommand(cwd, ["rev-parse", "HEAD"]);
  if (!commitHash.ok) {
    return commitHash;
  }

  const statusOutput = await runGitProbeCommand(cwd, ["status", "--porcelain", "--", "."]);
  if (!statusOutput.ok) {
    return statusOutput;
  }

  return {
    ok: true,
    commitHash: commitHash.stdout,
    dirty: statusOutput.stdout.length > 0,
    topLevelDir: topLevel.stdout,
  };
}
