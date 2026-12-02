import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER_BYTES = 1024 * 1024;
const ALLOWED_ENV_KEYS = ["PATH", "Path", "SystemRoot", "PATHEXT", "HOME", "USERPROFILE"] as const;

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

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const key of ALLOWED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

function classifyGitError(error: unknown): GitRevisionFailureReason {
  if (typeof error === "object" && error !== null) {
    const code = "code" in error ? (error as { code?: unknown }).code : undefined;
    if (code === "ENOENT") {
      return "git_unavailable";
    }
    const stderr = "stderr" in error ? String((error as { stderr?: unknown }).stderr ?? "") : "";
    if (code === 128 || stderr.toLowerCase().includes("not a git repository")) {
      return "not_a_git_repository";
    }
  }
  return "git_command_failed";
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env: buildSanitizedEnv(),
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    windowsHide: true,
  });
  return stdout.trim();
}

export async function readGitRevision(cwd: string): Promise<GitRevisionProbe> {
  try {
    const topLevelDir = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
    const commitHash = await runGit(cwd, ["rev-parse", "HEAD"]);
    const statusOutput = await runGit(cwd, ["status", "--porcelain", "--", "."]);
    return {
      ok: true,
      commitHash,
      dirty: statusOutput.length > 0,
      topLevelDir,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      reason: classifyGitError(error),
    };
  }
}
