import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { buildSanitizedProcessEnv } from "./envSanitizer.js";

const POSIX_SIGKILL_GRACE_MS = 150;
const KILLER_HELPER_TIMEOUT_MS = 3_000;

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

function resolveTaskkillPath(): string {
  const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"];
  if (systemRoot !== undefined && systemRoot.length > 0) {
    return path.join(systemRoot, "System32", "taskkill.exe");
  }
  return "taskkill";
}

function runWindowsKillHelper(
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (succeeded: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(succeeded);
    };

    try {
      const killer = spawn(executable, [...args], {
        shell: false,
        windowsHide: true,
        stdio: "ignore",
        env,
      });

      const timer = setTimeout(() => {
        safeKillChild(killer, "SIGKILL");
        finish(false);
      }, KILLER_HELPER_TIMEOUT_MS);
      timer.unref();

      killer.once("error", () => {
        clearTimeout(timer);
        finish(false);
      });

      killer.once("close", (code: number | null) => {
        clearTimeout(timer);
        finish(code === 0);
      });
    } catch {
      finish(false);
    }
  });
}

async function killWindowsProcessTree(child: ChildProcess, pid: number): Promise<void> {
  const safePid = Math.trunc(pid);
  if (!Number.isSafeInteger(safePid) || safePid <= 0) {
    safeKillChild(child, "SIGKILL");
    return;
  }

  const envResult = buildSanitizedProcessEnv();
  const helperEnv = envResult.ok ? envResult.value : {};

  const taskkillOk = await runWindowsKillHelper(
    resolveTaskkillPath(),
    ["/PID", String(safePid), "/T", "/F"],
    helperEnv,
  );
  if (taskkillOk) {
    return;
  }

  // Fallback for restricted Windows tokens/sandboxes where taskkill fails WMI/auth checks:
  // .NET Process.Kill(true) terminates the entire process tree natively via Win32 APIs.
  const pwshOk = await runWindowsKillHelper(
    "pwsh",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `[System.Diagnostics.Process]::GetProcessById(${String(safePid)}).Kill($true)`,
    ],
    helperEnv,
  );
  if (!pwshOk) {
    safeKillChild(child, "SIGKILL");
  }
}

function killPosixProcessTree(child: ChildProcess, pid: number): Promise<void> {
  return new Promise((resolve) => {
    // Child is spawned with `detached: true` on POSIX so `-pid` targets its entire process group.
    safeKillPid(-pid, "SIGTERM");
    safeKillChild(child, "SIGTERM");

    const timer = setTimeout(() => {
      safeKillPid(-pid, "SIGKILL");
      safeKillChild(child, "SIGKILL");
      resolve();
    }, POSIX_SIGKILL_GRACE_MS);
    timer.unref();
  });
}

/**
 * Terminates a child process and its descendants.
 * Verified on Windows (`win32`: `taskkill /PID <pid> /T /F` with `.NET Process.Kill(true)`
 * fallback for restricted tokens); POSIX branch uses detached process-group signaling
 * (`process.kill(-pid, SIGTERM/SIGKILL)`).
 */
export async function killProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || pid <= 0) {
    return;
  }

  if (process.platform === "win32") {
    await killWindowsProcessTree(child, pid);
    return;
  }

  await killPosixProcessTree(child, pid);
}
