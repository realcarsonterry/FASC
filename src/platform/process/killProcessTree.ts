import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { buildSanitizedProcessEnv } from "./envSanitizer.js";
import { buildWindowsKillTreeCommand } from "./windowsKillTreeScript.js";

const POSIX_SIGKILL_GRACE_MS = 150;
const WINDOWS_TASKKILL_SETTLE_MS = 100;
const WINDOWS_ROOT_EXIT_WAIT_MS = 500;
const MAX_HELPER_STDERR_BYTES = 4_096;

export const TASKKILL_TIMEOUT_MS = 3_000;
export const PWSH_KILLER_TIMEOUT_MS = 15_000;
export const POWERSHELL_KILLER_TIMEOUT_MS = 15_000;

export interface WindowsKillHelperRequest {
  readonly executable: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}

export interface WindowsKillHelperResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stderr: string;
  readonly errorCode?: string;
}

export type WindowsKillHelperRunner = (
  request: WindowsKillHelperRequest,
) => Promise<WindowsKillHelperResult>;

export interface KillProcessTreeOptions {
  readonly platform?: NodeJS.Platform;
  readonly taskkillTimeoutMs?: number;
  readonly pwshTimeoutMs?: number;
  readonly powershellTimeoutMs?: number;
  readonly runWindowsHelper?: WindowsKillHelperRunner;
}

function safeKillPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Process or process group already exited; ignore ESRCH/EPERM during cleanup.
  }
}

function safeKillChild(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    child.kill(signal);
  } catch {
    // Child already exited.
  }
}

function extractNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function resolveTaskkillPath(): string {
  const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"];
  if (systemRoot !== undefined && systemRoot.length > 0) {
    return path.join(systemRoot, "System32", "taskkill.exe");
  }
  return "taskkill";
}

function isProcessAlreadyExitedResult(result: WindowsKillHelperResult): boolean {
  if (result.ok) {
    return true;
  }
  if (result.timedOut) {
    return false;
  }
  return (
    /ArgumentException/i.test(result.stderr) ||
    /Process with an Id of \d+ is not running/i.test(result.stderr) ||
    /NoProcessFoundForGivenId/i.test(result.stderr)
  );
}

function attachBoundedStderr(child: ChildProcess): () => string {
  const chunks: Buffer[] = [];
  let bytes = 0;
  child.stderr?.on("data", (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    const remaining = MAX_HELPER_STDERR_BYTES - bytes;
    if (remaining <= 0 || buffer.length === 0) {
      return;
    }
    const slice = buffer.length <= remaining ? buffer : buffer.subarray(0, remaining);
    chunks.push(slice);
    bytes += slice.length;
  });
  return () => Buffer.concat(chunks, bytes).toString("utf8");
}

export function runWindowsKillHelper(
  request: WindowsKillHelperRequest,
): Promise<WindowsKillHelperResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: WindowsKillHelperResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    try {
      const killer = spawn(request.executable, [...request.args], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
        env: request.env,
      });
      const readStderr = attachBoundedStderr(killer);

      const timer = setTimeout(() => {
        killer.stderr?.destroy();
        safeKillChild(killer, "SIGKILL");
        finish({ ok: false, exitCode: null, timedOut: true, stderr: readStderr() });
      }, Math.max(1, request.timeoutMs));
      timer.unref();

      killer.once("error", (error: unknown) => {
        clearTimeout(timer);
        const errorCode = extractNodeErrorCode(error);
        finish({
          ok: false,
          exitCode: null,
          timedOut: false,
          stderr: readStderr(),
          ...(errorCode !== undefined ? { errorCode } : {}),
        });
      });

      killer.once("close", (code: number | null) => {
        clearTimeout(timer);
        finish({ ok: code === 0, exitCode: code, timedOut: false, stderr: readStderr() });
      });
    } catch (error: unknown) {
      const errorCode = extractNodeErrorCode(error);
      finish({
        ok: false,
        exitCode: null,
        timedOut: false,
        stderr: "",
        ...(errorCode !== undefined ? { errorCode } : {}),
      });
    }
  });
}

interface ResolvedWindowsKillConfig {
  readonly taskkillTimeoutMs: number;
  readonly pwshTimeoutMs: number;
  readonly powershellTimeoutMs: number;
  readonly runHelper: WindowsKillHelperRunner;
}

function resolveWindowsKillConfig(options?: KillProcessTreeOptions): ResolvedWindowsKillConfig {
  return {
    taskkillTimeoutMs: options?.taskkillTimeoutMs ?? TASKKILL_TIMEOUT_MS,
    pwshTimeoutMs: options?.pwshTimeoutMs ?? PWSH_KILLER_TIMEOUT_MS,
    powershellTimeoutMs: options?.powershellTimeoutMs ?? POWERSHELL_KILLER_TIMEOUT_MS,
    runHelper: options?.runWindowsHelper ?? runWindowsKillHelper,
  };
}

function isPidStillAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return extractNodeErrorCode(error) === "EPERM";
  }
}

async function waitForWindowsTaskkillTeardown(pid: number): Promise<void> {
  const deadline = Date.now() + WINDOWS_ROOT_EXIT_WAIT_MS;
  while (Date.now() < deadline && isPidStillAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await new Promise((resolve) => setTimeout(resolve, WINDOWS_TASKKILL_SETTLE_MS));
}

async function killWindowsProcessTree(
  child: ChildProcess,
  pid: number,
  options?: KillProcessTreeOptions,
): Promise<void> {
  const safePid = Math.trunc(pid);
  if (!Number.isSafeInteger(safePid) || safePid <= 0) {
    safeKillChild(child, "SIGKILL");
    return;
  }

  const envResult = buildSanitizedProcessEnv({
    extraAllowedKeys: ["LOCALAPPDATA"],
    envOverrides: { PSModulePath: "" },
  });
  const helperEnv = envResult.ok ? envResult.value : {};
  const config = resolveWindowsKillConfig(options);

  const taskkillResult = await config.runHelper({
    executable: resolveTaskkillPath(),
    args: ["/PID", String(safePid), "/T", "/F"],
    env: helperEnv,
    timeoutMs: config.taskkillTimeoutMs,
  });
  if (taskkillResult.ok) {
    if (options?.runWindowsHelper === undefined) {
      await waitForWindowsTaskkillTeardown(safePid);
    }
    return;
  }

  // Fallback for restricted Windows tokens/sandboxes where taskkill fails WMI/auth checks:
  // both `pwsh` and `powershell.exe` run the same zero-WMI/CIM Win32 Toolhelp32 snapshot
  // bottom-up killer that verifies creation times, holds handles, terminates leaves first,
  // and waits for all descendant handles to exit before returning.
  // `-InputFormat None` prevents Windows PowerShell 5.1 from blocking on headless CI stdin.
  const killTreeCommand = buildWindowsKillTreeCommand(safePid, process.pid);
  const psArgs = [
    "-NoProfile",
    "-NonInteractive",
    "-InputFormat",
    "None",
    "-Command",
    killTreeCommand,
  ];
  const pwshResult = await config.runHelper({
    executable: "pwsh",
    args: psArgs,
    env: helperEnv,
    timeoutMs: config.pwshTimeoutMs,
  });
  if (isProcessAlreadyExitedResult(pwshResult)) {
    return;
  }

  if (pwshResult.errorCode === "ENOENT") {
    const powershellResult = await config.runHelper({
      executable: "powershell.exe",
      args: psArgs,
      env: helperEnv,
      timeoutMs: config.powershellTimeoutMs,
    });
    if (isProcessAlreadyExitedResult(powershellResult)) {
      return;
    }
  }

  safeKillChild(child, "SIGKILL");
}

function killPosixProcessTree(child: ChildProcess, pid: number): Promise<void> {
  return new Promise((resolve) => {
    // Child is spawned with `detached: true` on POSIX so `-pid` targets its entire process group.
    // Do NOT unref this 150ms timer: in standalone CLI runs (e.g. managed-service teardown), it can
    // be the last active handle on the event loop, so unreffing lets Node exit(0) before stdout flush.
    safeKillPid(-pid, "SIGTERM");
    safeKillChild(child, "SIGTERM");

    setTimeout(() => {
      safeKillPid(-pid, "SIGKILL");
      safeKillChild(child, "SIGKILL");
      resolve();
    }, POSIX_SIGKILL_GRACE_MS);
  });
}

/**
 * Terminates a child process and its descendants.
 * Verified on Windows (`win32`: `taskkill /PID <pid> /T /F` with zero-WMI/CIM Win32
 * Toolhelp32 bottom-up snapshot fallback shared by `pwsh` and `powershell.exe` for
 * restricted tokens); POSIX branch uses detached process-group signaling
 * (`process.kill(-pid, SIGTERM/SIGKILL)`).
 */
export async function killProcessTree(
  child: ChildProcess,
  options?: KillProcessTreeOptions,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || pid <= 0) {
    return;
  }

  const effectivePlatform = options?.platform ?? process.platform;
  if (effectivePlatform === "win32") {
    await killWindowsProcessTree(child, pid, options);
    return;
  }

  await killPosixProcessTree(child, pid);
}
