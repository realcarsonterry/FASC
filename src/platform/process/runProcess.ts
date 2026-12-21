import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { buildSanitizedProcessEnv } from "./envSanitizer.js";
import { killProcessTree } from "./killProcessTree.js";
import type {
  ProcessExecutionError,
  ProcessExecutionOutput,
  ProcessTerminationReason,
  RunProcessOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_STREAM_BYTES = 1024 * 1024;
const POST_KILL_SETTLE_MS = 3_000;

interface BoundedStreamCollector {
  push(chunk: Buffer): void;
  toString(): string;
  readonly truncated: boolean;
}

function createBoundedStreamCollector(maxBytes: number): BoundedStreamCollector {
  const limit = Math.max(0, maxBytes);
  const chunks: Buffer[] = [];
  let collectedBytes = 0;
  let truncated = false;

  return {
    push(chunk: Buffer): void {
      if (chunk.length === 0) {
        return;
      }
      const remaining = limit - collectedBytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      if (chunk.length <= remaining) {
        chunks.push(chunk);
        collectedBytes += chunk.length;
        return;
      }
      chunks.push(chunk.subarray(0, remaining));
      collectedBytes += remaining;
      truncated = true;
    },
    toString(): string {
      return Buffer.concat(chunks, collectedBytes).toString("utf8");
    },
    get truncated(): boolean {
      return truncated;
    },
  };
}

function validateRunOptions(options: RunProcessOptions): ProcessExecutionError | null {
  if (options.command.trim().length === 0 || options.command.includes("\0")) {
    return {
      code: "INVALID_COMMAND",
      message: "Process command must be a non-empty executable name without null bytes.",
    };
  }
  for (const arg of options.args) {
    if (arg.includes("\0")) {
      return {
        code: "INVALID_COMMAND",
        message: "Process arguments must not contain null bytes.",
      };
    }
  }
  if (options.signal?.aborted) {
    return {
      code: "ALREADY_ABORTED",
      message: "Process execution was aborted before spawning.",
    };
  }
  return null;
}

function extractNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function createSpawnError(command: string, error: unknown): ProcessExecutionError {
  const systemCode = extractNodeErrorCode(error);
  const baseMessage =
    systemCode === "ENOENT"
      ? `Executable '${command}' was not found.`
      : `Failed to spawn executable '${command}'.`;
  return systemCode !== undefined
    ? { code: "SPAWN_FAILED", message: baseMessage, systemCode }
    : { code: "SPAWN_FAILED", message: baseMessage };
}

function attachStreamReaders(
  child: ChildProcess,
  stdoutCollector: BoundedStreamCollector,
  stderrCollector: BoundedStreamCollector,
): void {
  child.stdout?.on("data", (chunk: Buffer | string) => {
    stdoutCollector.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderrCollector.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
  });
}

function buildExecutionOutput(params: {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdoutCollector: BoundedStreamCollector;
  readonly stderrCollector: BoundedStreamCollector;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly durationMs: number;
}): ProcessExecutionOutput {
  const terminationReason: ProcessTerminationReason = params.timedOut
    ? "timed_out"
    : params.aborted
      ? "aborted"
      : "completed";
  const stdoutTruncated = params.stdoutCollector.truncated;
  const stderrTruncated = params.stderrCollector.truncated;

  return {
    exitCode: params.exitCode,
    signal: params.signal,
    stdout: params.stdoutCollector.toString(),
    stderr: params.stderrCollector.toString(),
    stdoutTruncated,
    stderrTruncated,
    outputTruncated: stdoutTruncated || stderrTruncated,
    timedOut: params.timedOut,
    aborted: params.aborted,
    terminationReason,
    durationMs: params.durationMs,
  };
}

function spawnControlledChild(
  options: RunProcessOptions,
  env: NodeJS.ProcessEnv,
): ChildProcess {
  return spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function schedulePostKillFallback(
  child: ChildProcess,
  onFallback: () => void,
): NodeJS.Timeout {
  const timer = setTimeout(() => {
    child.stdout?.destroy();
    child.stderr?.destroy();
    onFallback();
  }, POST_KILL_SETTLE_MS);
  timer.unref();
  return timer;
}

interface ProcessMonitorState {
  settled: boolean;
  timedOut: boolean;
  aborted: boolean;
  killing: boolean;
  killPromise: Promise<void> | null;
  postKillTimer: NodeJS.Timeout | undefined;
}

function startChildTermination(
  child: ChildProcess,
  state: ProcessMonitorState,
  reason: "timed_out" | "aborted",
  onFallbackSettle: () => void,
): void {
  if (state.settled || state.killing) {
    return;
  }
  state.killing = true;
  state.timedOut = reason === "timed_out";
  state.aborted = reason === "aborted";
  state.killPromise = killProcessTree(child)
    .catch(() => undefined)
    .finally(() => {
      if (!state.settled) {
        state.postKillTimer = schedulePostKillFallback(child, onFallbackSettle);
      }
    });
}

function monitorChildProcess(
  child: ChildProcess,
  options: RunProcessOptions,
  startedAt: number,
): Promise<Result<ProcessExecutionOutput, ProcessExecutionError>> {
  const stdoutCollector = createBoundedStreamCollector(
    options.maxStdoutBytes ?? DEFAULT_MAX_STREAM_BYTES,
  );
  const stderrCollector = createBoundedStreamCollector(
    options.maxStderrBytes ?? DEFAULT_MAX_STREAM_BYTES,
  );
  attachStreamReaders(child, stdoutCollector, stderrCollector);

  return new Promise((resolve) => {
    const state: ProcessMonitorState = {
      settled: false,
      timedOut: false,
      aborted: false,
      killing: false,
      killPromise: null,
      postKillTimer: undefined,
    };

    const snapshot = (
      exitCode: number | null,
      signal: NodeJS.Signals | null,
    ): ProcessExecutionOutput =>
      buildExecutionOutput({
        exitCode,
        signal,
        stdoutCollector,
        stderrCollector,
        timedOut: state.timedOut,
        aborted: state.aborted,
        durationMs: Date.now() - startedAt,
      });

    const settle = (result: Result<ProcessExecutionOutput, ProcessExecutionError>): void => {
      if (state.settled) {
        return;
      }
      state.settled = true;
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      if (state.postKillTimer !== undefined) {
        clearTimeout(state.postKillTimer);
      }
      options.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const triggerTermination = (reason: "timed_out" | "aborted"): void => {
      startChildTermination(child, state, reason, () => settle(ok(snapshot(null, "SIGKILL"))));
    };

    const onAbort = (): void => triggerTermination("aborted");
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutTimer =
      timeoutMs > 0 ? setTimeout(() => triggerTermination("timed_out"), timeoutMs) : undefined;
    timeoutTimer?.unref();

    child.once("error", (error: unknown) => settle(err(createSpawnError(options.command, error))));
    child.once("close", (exitCode, signal) => {
      const finalize = (): void => settle(ok(snapshot(exitCode, signal)));
      if (state.killPromise !== null) {
        void state.killPromise.finally(finalize);
        return;
      }
      finalize();
    });
  });
}

export async function runProcess(
  options: RunProcessOptions,
): Promise<Result<ProcessExecutionOutput, ProcessExecutionError>> {
  const validationError = validateRunOptions(options);
  if (validationError !== null) {
    return err(validationError);
  }

  const envResult = buildSanitizedProcessEnv({
    ...(options.envOverrides !== undefined ? { envOverrides: options.envOverrides } : {}),
    ...(options.extraAllowedEnvKeys !== undefined
      ? { extraAllowedKeys: options.extraAllowedEnvKeys }
      : {}),
  });
  if (!envResult.ok) {
    return envResult;
  }

  const startedAt = Date.now();
  let child: ChildProcess;
  try {
    child = spawnControlledChild(options, envResult.value);
  } catch (error: unknown) {
    return err(createSpawnError(options.command, error));
  }

  return monitorChildProcess(child, options, startedAt);
}
