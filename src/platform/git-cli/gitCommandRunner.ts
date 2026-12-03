import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import { runProcess } from "../process/runProcess.js";
import type { ProcessExecutionError, ProcessExecutionOutput } from "../process/types.js";
import type { GitCliError, ResolvedGitClientOptions } from "./types.js";

export const GIT_HARDENING_CONFIG_ARGS: readonly string[] = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.longpaths=true",
  "-c",
  "core.quotepath=false",
  "-c",
  "advice.detachedHead=false",
];

const GIT_SAFE_ENV_OVERRIDES: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
};

const GIT_READONLY_ENV_OVERRIDES: Readonly<Record<string, string>> = {
  ...GIT_SAFE_ENV_OVERRIDES,
  GIT_OPTIONAL_LOCKS: "0",
};

export interface GitExecOptions {
  readonly readOnly?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

function mapProcessError(error: ProcessExecutionError): GitCliError {
  if (error.code === "SPAWN_FAILED" && error.systemCode === "ENOENT") {
    return { code: "GIT_UNAVAILABLE", message: "Git executable was not found in PATH." };
  }
  if (error.code === "ALREADY_ABORTED") {
    return { code: "GIT_ABORTED", message: "Git command was aborted before execution." };
  }
  return { code: "GIT_COMMAND_FAILED", message: error.message };
}

function summarizeGitStderr(stderr: string, stdout: string): string {
  const combined = (stderr.trim() || stdout.trim()).replaceAll("\r\n", "\n");
  const firstLine = combined.split("\n")[0]?.trim() ?? "";
  return firstLine.length > 0 ? firstLine.slice(0, 240) : "Git command exited with an error.";
}

export function classifyFailedGitOutput(output: ProcessExecutionOutput): GitCliError {
  if (output.timedOut) {
    return { code: "GIT_TIMED_OUT", message: "Git command timed out." };
  }
  if (output.aborted) {
    return { code: "GIT_ABORTED", message: "Git command was aborted." };
  }

  const lower = `${output.stderr}\n${output.stdout}`.toLowerCase();
  if (lower.includes("not a git repository")) {
    return {
      code: "NOT_A_GIT_REPOSITORY",
      message: "Target directory is not inside a Git repository.",
      exitCode: output.exitCode,
    };
  }
  if (lower.includes("not possible to fast-forward") || lower.includes("cannot fast-forward")) {
    return {
      code: "FF_MERGE_FAILED",
      message: "Fast-forward merge is not possible because branches diverged.",
      exitCode: output.exitCode,
    };
  }
  if (lower.includes("nothing to commit") || lower.includes("nothing added to commit")) {
    return {
      code: "NOTHING_TO_COMMIT",
      message: "No staged changes are available to commit.",
      exitCode: output.exitCode,
    };
  }
  return {
    code: "GIT_COMMAND_FAILED",
    message: summarizeGitStderr(output.stderr, output.stdout),
    exitCode: output.exitCode,
  };
}

export function isSafeGitRefName(value: string): boolean {
  return value.length > 0 && !value.startsWith("-") && !value.includes("\0") && !value.includes("..");
}

export function validateStagePaths(relativePaths: readonly string[]): GitCliError | null {
  if (relativePaths.length === 0) {
    return {
      code: "INVALID_GIT_ARGUMENT",
      message: "At least one explicit workspace-relative file path must be provided for staging.",
    };
  }
  for (const rawPath of relativePaths) {
    if (rawPath.startsWith("-")) {
      return { code: "INVALID_GIT_ARGUMENT", message: "Staged file path must not start with '-'." };
    }
    const parsed = createWorkspacePath(rawPath);
    if (!parsed.ok) {
      return {
        code: "INVALID_GIT_ARGUMENT",
        message: `Invalid staged file path '${rawPath}': ${parsed.error.message}`,
      };
    }
  }
  return null;
}

export async function execGitRaw(
  cwd: string,
  args: readonly string[],
  options: ResolvedGitClientOptions,
  execOptions?: GitExecOptions,
): Promise<Result<ProcessExecutionOutput, GitCliError>> {
  const signal = execOptions?.signal;
  const envOverrides =
    execOptions?.readOnly === true ? GIT_READONLY_ENV_OVERRIDES : GIT_SAFE_ENV_OVERRIDES;
  const processResult = await runProcess({
    command: "git",
    args: [...GIT_HARDENING_CONFIG_ARGS, ...args],
    cwd,
    timeoutMs: execOptions?.timeoutMs ?? options.timeoutMs,
    maxStdoutBytes: options.maxOutputBytes,
    maxStderrBytes: options.maxOutputBytes,
    envOverrides,
    ...(signal !== undefined ? { signal } : {}),
  });
  return processResult.ok ? ok(processResult.value) : err(mapProcessError(processResult.error));
}

export async function execGitChecked(
  cwd: string,
  args: readonly string[],
  options: ResolvedGitClientOptions,
  execOptions?: GitExecOptions,
): Promise<Result<ProcessExecutionOutput, GitCliError>> {
  const rawResult = await execGitRaw(cwd, args, options, execOptions);
  if (!rawResult.ok) {
    return rawResult;
  }
  const output = rawResult.value;
  if (output.timedOut || output.aborted || output.exitCode !== 0) {
    return err(classifyFailedGitOutput(output));
  }
  return ok(output);
}
