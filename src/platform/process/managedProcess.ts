import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { buildSanitizedProcessEnv } from "./envSanitizer.js";
import { killProcessTree } from "./killProcessTree.js";
import type { ProcessExecutionError } from "./types.js";

const DEFAULT_MAX_STREAM_BYTES = 256 * 1024;
const POST_KILL_SETTLE_MS = 3_000;
const DEFAULT_POLL_INTERVAL_MS = 50;

export interface ManagedProcessOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly extraAllowedEnvKeys?: readonly string[];
}

export interface ManagedProcessOutputSnapshot {
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export interface ManagedProcessExit {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly aborted: boolean;
  readonly stopped: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type ManagedProcessWaitError =
  | { readonly code: "WAIT_TIMEOUT"; readonly message: string }
  | { readonly code: "WAIT_ABORTED"; readonly message: string }
  | { readonly code: "PROCESS_EXITED_EARLY"; readonly message: string; readonly exit: ManagedProcessExit };

export interface ManagedProcessHandle {
  readonly pid: number | null;
  isRunning(): boolean;
  waitForExit(): Promise<ManagedProcessExit>;
  waitUntil(
    predicate: () => Promise<boolean> | boolean,
    options: { readonly timeoutMs: number; readonly pollIntervalMs?: number; readonly signal?: AbortSignal },
  ): Promise<Result<void, ManagedProcessWaitError>>;
  stop(): Promise<ManagedProcessExit>;
  getOutputSnapshot(): ManagedProcessOutputSnapshot;
}

interface BoundedCollector {
  push(chunk: Buffer): void;
  toString(): string;
  readonly truncated: boolean;
}

function createBoundedCollector(maxBytes: number): BoundedCollector {
  const limit = Math.max(0, maxBytes);
  const chunks: Buffer[] = [];
  let bytes = 0;
  let truncated = false;
  return {
    push(chunk: Buffer): void {
      if (chunk.length === 0) return;
      const remaining = limit - bytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      if (chunk.length <= remaining) {
        chunks.push(chunk);
        bytes += chunk.length;
        return;
      }
      chunks.push(chunk.subarray(0, remaining));
      bytes += remaining;
      truncated = true;
    },
    toString(): string {
      return Buffer.concat(chunks, bytes).toString("utf8");
    },
    get truncated(): boolean {
      return truncated;
    },
  };
}

function validateManagedOptions(options: ManagedProcessOptions): ProcessExecutionError | null {
  if (options.command.trim().length === 0 || options.command.includes("\0")) {
    return {
      code: "INVALID_COMMAND",
      message: "Managed process command must be a non-empty executable name without null bytes.",
    };
  }
  for (const arg of options.args) {
    if (arg.includes("\0")) {
      return {
        code: "INVALID_COMMAND",
        message: "Managed process arguments must not contain null bytes.",
      };
    }
  }
  if (options.signal?.aborted) {
    return {
      code: "ALREADY_ABORTED",
      message: "Managed process start was aborted before spawning.",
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
  const message =
    systemCode === "ENOENT"
      ? `Executable '${command}' was not found.`
      : `Failed to spawn managed executable '${command}'.`;
  return systemCode !== undefined
    ? { code: "SPAWN_FAILED", message, systemCode }
    : { code: "SPAWN_FAILED", message };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function createWaitUntilLoop(
  isRunning: () => boolean,
  waitForExit: () => Promise<ManagedProcessExit>,
  parentSignal: AbortSignal | undefined,
): ManagedProcessHandle["waitUntil"] {
  return async (predicate, waitOptions) => {
    const deadline = Date.now() + Math.max(1, waitOptions.timeoutMs);
    const pollMs = Math.max(10, waitOptions.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    while (true) {
      if (parentSignal?.aborted || waitOptions.signal?.aborted) {
        return err({ code: "WAIT_ABORTED", message: "Managed process readiness wait was aborted." });
      }
      if (!isRunning()) {
        const exit = await waitForExit();
        return err({
          code: "PROCESS_EXITED_EARLY",
          message: `Managed process exited before becoming ready (exitCode=${String(exit.exitCode)}).`,
          exit,
        });
      }
      if (await predicate()) {
        return ok(undefined);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return err({
          code: "WAIT_TIMEOUT",
          message: `Managed process did not become ready within ${String(waitOptions.timeoutMs)}ms.`,
        });
      }
      await sleepWithAbort(Math.min(pollMs, remaining), waitOptions.signal ?? parentSignal);
    }
  };
}

function attachStreamCollectors(
  child: ChildProcess,
  options: ManagedProcessOptions,
): { readonly stdoutCollector: BoundedCollector; readonly stderrCollector: BoundedCollector } {
  const stdoutCollector = createBoundedCollector(options.maxStdoutBytes ?? DEFAULT_MAX_STREAM_BYTES);
  const stderrCollector = createBoundedCollector(options.maxStderrBytes ?? DEFAULT_MAX_STREAM_BYTES);
  child.stdout?.on("data", (chunk: Buffer | string) => {
    stdoutCollector.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderrCollector.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
  });
  return { stdoutCollector, stderrCollector };
}

interface ManagedLifecycleState {
  running: boolean;
  aborted: boolean;
  stopped: boolean;
  settled: boolean;
  killPromise: Promise<void> | null;
  postKillTimer: NodeJS.Timeout | undefined;
  stopPromise: Promise<ManagedProcessExit> | null;
}

function createManagedStopController(params: {
  readonly child: ChildProcess;
  readonly state: ManagedLifecycleState;
  readonly exitPromise: Promise<ManagedProcessExit>;
  readonly settle: (exitCode: number | null, signal: NodeJS.Signals | null) => void;
}): (fromAbort: boolean) => Promise<ManagedProcessExit> {
  const { child, state, exitPromise, settle } = params;
  return (fromAbort: boolean): Promise<ManagedProcessExit> => {
    if (fromAbort) state.aborted = true;
    state.stopped = true;
    if (state.stopPromise !== null) return state.stopPromise;
    state.stopPromise = (async () => {
      if (!state.settled) {
        state.killPromise = killProcessTree(child)
          .catch(() => undefined)
          .finally(() => {
            if (!state.settled) {
              state.postKillTimer = setTimeout(() => {
                child.stdout?.destroy();
                child.stderr?.destroy();
                settle(null, "SIGKILL");
              }, POST_KILL_SETTLE_MS);
              state.postKillTimer.unref();
            }
          });
        await state.killPromise;
      }
      return exitPromise;
    })();
    return state.stopPromise;
  };
}

function attachManagedLifecycle(
  child: ChildProcess,
  options: ManagedProcessOptions,
  startedAt: number,
): ManagedProcessHandle {
  const { stdoutCollector, stderrCollector } = attachStreamCollectors(child, options);
  const state: ManagedLifecycleState = {
    running: true,
    aborted: false,
    stopped: false,
    settled: false,
    killPromise: null,
    postKillTimer: undefined,
    stopPromise: null,
  };
  let resolveExit!: (value: ManagedProcessExit) => void;
  const exitPromise = new Promise<ManagedProcessExit>((resolve) => {
    resolveExit = resolve;
  });

  const settle = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
    if (state.settled) return;
    state.settled = true;
    state.running = false;
    if (state.postKillTimer !== undefined) clearTimeout(state.postKillTimer);
    options.signal?.removeEventListener("abort", onAbort);
    resolveExit({
      exitCode,
      signal,
      aborted: state.aborted,
      stopped: state.stopped,
      durationMs: Date.now() - startedAt,
      stdout: stdoutCollector.toString(),
      stderr: stderrCollector.toString(),
    });
  };

  const stopImpl = createManagedStopController({ child, state, exitPromise, settle });
  const onAbort = (): void => {
    void stopImpl(true);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  child.once("error", () => settle(null, null));
  child.once("close", (exitCode, signal) => {
    if (state.killPromise !== null) {
      void state.killPromise.finally(() => settle(exitCode, signal));
      return;
    }
    settle(exitCode, signal);
  });

  const isRunning = (): boolean => state.running && !state.settled;
  return {
    pid: child.pid ?? null,
    isRunning,
    waitForExit: () => exitPromise,
    waitUntil: createWaitUntilLoop(isRunning, () => exitPromise, options.signal),
    stop: () => stopImpl(false),
    getOutputSnapshot: () => ({
      stdout: stdoutCollector.toString(),
      stderr: stderrCollector.toString(),
      stdoutTruncated: stdoutCollector.truncated,
      stderrTruncated: stderrCollector.truncated,
    }),
  };
}

export function spawnManagedProcess(
  options: ManagedProcessOptions,
): Result<ManagedProcessHandle, ProcessExecutionError> {
  const validationError = validateManagedOptions(options);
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
    child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: envResult.value,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error: unknown) {
    return err(createSpawnError(options.command, error));
  }

  return ok(attachManagedLifecycle(child, options, startedAt));
}
