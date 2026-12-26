import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  POWERSHELL_KILLER_TIMEOUT_MS,
  PWSH_KILLER_TIMEOUT_MS,
  TASKKILL_TIMEOUT_MS,
  killProcessTree,
  runWindowsKillHelper,
} from "../../../src/platform/process/killProcessTree.js";
import type {
  WindowsKillHelperRequest,
  WindowsKillHelperResult,
} from "../../../src/platform/process/killProcessTree.js";
import { spawnManagedProcess } from "../../../src/platform/process/managedProcess.js";

const tempDirs: string[] = [];
const cleanupPids: number[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-kill-tree-test-"));
  tempDirs.push(dir);
  return dir;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    return code === "EPERM";
  }
}

async function waitForFileContent(filePath: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf8").trim();
      if (content.length > 0) {
        return content;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for non-empty file: ${filePath}`);
}

async function waitForPidExit(pid: number, maxWaitMs: number): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return !isPidAlive(pid);
}

afterEach(() => {
  for (const pid of cleanupPids.splice(0, cleanupPids.length)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already terminated.
    }
  }
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("platform/process killProcessTree", () => {
  it("separates taskkill and pwsh timeout budgets and does not degrade when pwsh is slower than 3s", async () => {
    expect(TASKKILL_TIMEOUT_MS).toBe(3_000);
    expect(PWSH_KILLER_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);
    expect(POWERSHELL_KILLER_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);

    const killSpy = vi.fn(() => true);
    const fakeChild = { pid: 42424, kill: killSpy } as unknown as ChildProcess;
    const calls: WindowsKillHelperRequest[] = [];

    const runWindowsHelper = async (
      request: WindowsKillHelperRequest,
    ): Promise<WindowsKillHelperResult> => {
      calls.push(request);
      if (calls.length === 1) {
        return {
          ok: false,
          exitCode: 1,
          timedOut: false,
          stderr: "ERROR: The user name or password is incorrect.",
        };
      }
      // Simulate a slow pwsh cold start that exceeds the old 3s helper cap under load,
      // while staying within the expanded pwsh budget.
      await new Promise((resolve) => setTimeout(resolve, 80));
      return {
        ok: true,
        exitCode: 0,
        timedOut: false,
        stderr: "",
      };
    };

    await killProcessTree(fakeChild, {
      platform: "win32",
      runWindowsHelper,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.executable.toLowerCase()).toContain("taskkill");
    expect(calls[0]?.timeoutMs).toBe(TASKKILL_TIMEOUT_MS);
    expect(calls[1]?.executable).toBe("pwsh");
    expect(calls[1]?.timeoutMs).toBe(PWSH_KILLER_TIMEOUT_MS);
    const pwshCommand = calls[1]?.args.join(" ") ?? "";
    expect(pwshCommand).toContain("CreateToolhelp32Snapshot");
    expect(pwshCommand).toContain("GetProcessTimes");
    expect(pwshCommand).toContain("TerminateProcess");
    expect(pwshCommand).toContain("WaitForSingleObject");
    expect(pwshCommand).toContain("[uint32]42424");
    expect(pwshCommand).not.toContain(".Kill($true)");
    expect(pwshCommand).not.toContain("Get-CimInstance");
    // Must not degrade to single-process child.kill("SIGKILL") when pwsh succeeds.
    expect(killSpy).not.toHaveBeenCalled();
  });

  it("allows real helper execution slower than 3s when given PWSH_KILLER_TIMEOUT_MS and enforces tight timeouts", async () => {
    const tightResult = await runWindowsKillHelper({
      executable: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(0), 2000)"],
      env: process.env,
      timeoutMs: 150,
    });
    expect(tightResult.ok).toBe(false);
    expect(tightResult.timedOut).toBe(true);

    const wideResult = await runWindowsKillHelper({
      executable: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(0), 3300)"],
      env: process.env,
      timeoutMs: PWSH_KILLER_TIMEOUT_MS,
    });

    expect(wideResult.ok).toBe(true);
    expect(wideResult.timedOut).toBe(false);
    expect(wideResult.exitCode).toBe(0);
  });

  it("treats pwsh ArgumentException as already terminated instead of degrading", async () => {
    const killSpy = vi.fn(() => true);
    const fakeChild = { pid: 55123, kill: killSpy } as unknown as ChildProcess;
    const calls: WindowsKillHelperRequest[] = [];

    await killProcessTree(fakeChild, {
      platform: "win32",
      runWindowsHelper: async (request) => {
        calls.push(request);
        if (calls.length === 1) {
          return {
            ok: false,
            exitCode: 1,
            timedOut: false,
            stderr: "ERROR: The user name or password is incorrect.",
          };
        }
        return {
          ok: false,
          exitCode: 1,
          timedOut: false,
          stderr:
            "MethodInvocationException: System.ArgumentException: Process with an Id of 55123 is not running.",
        };
      },
    });

    expect(calls).toHaveLength(2);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it("falls back to powershell.exe only when pwsh is missing (ENOENT) and then SIGKILL if all fail", async () => {
    const killSpy = vi.fn(() => true);
    const fakeChild = { pid: 61234, kill: killSpy } as unknown as ChildProcess;
    const calls: WindowsKillHelperRequest[] = [];

    await killProcessTree(fakeChild, {
      platform: "win32",
      runWindowsHelper: async (request) => {
        calls.push(request);
        if (request.executable === "pwsh") {
          return {
            ok: false,
            exitCode: null,
            timedOut: false,
            stderr: "",
            errorCode: "ENOENT",
          };
        }
        return {
          ok: false,
          exitCode: 1,
          timedOut: false,
          stderr: "failed",
        };
      },
    });

    expect(calls.map((call) => path.basename(call.executable).toLowerCase())).toEqual([
      expect.stringContaining("taskkill"),
      "pwsh",
      "powershell.exe",
    ]);
    expect(calls[2]?.timeoutMs).toBe(POWERSHELL_KILLER_TIMEOUT_MS);
    expect(killSpy).toHaveBeenCalledWith("SIGKILL");
  });

  it("terminates real child + grandchild holding tempDir cwd so immediate rmSync succeeds without EPERM", async () => {
    const tempDir = createTempDir();
    const lockedDir = path.join(tempDir, "worktree-cwd");
    fs.mkdirSync(lockedDir, { recursive: true });
    const pidFile = path.join(tempDir, "grandchild.pid");

    const parentScript = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {",
      "  cwd: process.argv[1],",
      "  stdio: 'ignore',",
      "});",
      "fs.writeFileSync(process.argv[2], String(grandchild.pid));",
      "setInterval(() => {}, 1000);",
    ].join(" ");

    const child = spawn(process.execPath, ["-e", parentScript, lockedDir, pidFile], {
      cwd: lockedDir,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: "ignore",
    });
    if (child.pid !== undefined) {
      cleanupPids.push(child.pid);
    }

    const grandchildPidText = await waitForFileContent(pidFile, 10_000);
    const grandchildPid = Number(grandchildPidText);
    expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
    cleanupPids.push(grandchildPid);
    expect(isPidAlive(grandchildPid)).toBe(true);

    await killProcessTree(child);

    // Immediate directory removal must succeed without EPERM once killProcessTree resolves.
    expect(() => fs.rmSync(lockedDir, { recursive: true, force: true })).not.toThrow();
    expect(fs.existsSync(lockedDir)).toBe(false);
    expect(await waitForPidExit(grandchildPid, 3_000)).toBe(true);
    expect(isPidAlive(grandchildPid)).toBe(false);
  });

  it("managedProcess.stop() waits for killProcessTree and releases grandchild cwd handles before resolving", async () => {
    const tempDir = createTempDir();
    const lockedDir = path.join(tempDir, "managed-cwd");
    fs.mkdirSync(lockedDir, { recursive: true });
    const pidFile = path.join(tempDir, "managed-grandchild.pid");

    const parentScript = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {",
      "  cwd: process.argv[1],",
      "  stdio: 'ignore',",
      "});",
      "fs.writeFileSync(process.argv[2], String(grandchild.pid));",
      "setInterval(() => {}, 1000);",
    ].join(" ");

    const spawned = spawnManagedProcess({
      command: process.execPath,
      args: ["-e", parentScript, lockedDir, pidFile],
      cwd: lockedDir,
    });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) {
      return;
    }

    const handle = spawned.value;
    if (handle.pid !== null) {
      cleanupPids.push(handle.pid);
    }

    const grandchildPid = Number(await waitForFileContent(pidFile, 10_000));
    expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
    cleanupPids.push(grandchildPid);

    const exit = await handle.stop();
    expect(exit.stopped).toBe(true);
    expect(() => fs.rmSync(lockedDir, { recursive: true, force: true })).not.toThrow();
    expect(fs.existsSync(lockedDir)).toBe(false);
    expect(await waitForPidExit(grandchildPid, 3_000)).toBe(true);
  });

  it("kills 12 concurrent 3-layer process trees (node -> shell -> node leaf) with 0 leaf escapes and 0 rmSync EPERM", async () => {
    const workerCount = 12;
    const isWindows = process.platform === "win32";
    const tempDir = createTempDir();
    const leafScriptPath = path.join(tempDir, "leaf.cjs");
    const rootScriptPath = path.join(tempDir, "root.cjs");

    fs.writeFileSync(
      leafScriptPath,
      [
        "const fs = require('node:fs');",
        "fs.writeFileSync(process.argv[2], String(process.pid));",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      "utf8",
    );

    fs.writeFileSync(
      rootScriptPath,
      [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "const lockedDir = process.argv[2];",
        "const leafScript = process.argv[3];",
        "const leafPidFile = process.argv[4];",
        "const midPidFile = process.argv[5];",
        "const isWin = process.platform === 'win32';",
        "const middle = isWin",
        "  ? spawn('\"' + process.execPath + '\" \"' + leafScript + '\" \"' + leafPidFile + '\"', { cwd: lockedDir, shell: true, windowsHide: true, stdio: 'pipe' })",
        "  : spawn('/bin/sh', ['-c', '\"$1\" \"$2\" \"$3\"', '_', process.execPath, leafScript, leafPidFile], { cwd: lockedDir, stdio: 'pipe' });",
        "if (middle.pid !== undefined) { fs.writeFileSync(midPidFile, String(middle.pid)); }",
        "middle.on('exit', (code) => process.exit(code ?? 0));",
      ].join("\n"),
      "utf8",
    );

    const workers = Array.from({ length: workerCount }, (_, index) => {
      const lockedDir = path.join(tempDir, `wt-${String(index)}`);
      fs.mkdirSync(lockedDir, { recursive: true });
      const leafPidFile = path.join(tempDir, `leaf-${String(index)}.pid`);
      const midPidFile = path.join(tempDir, `mid-${String(index)}.pid`);

      const child = spawn(
        process.execPath,
        [rootScriptPath, lockedDir, leafScriptPath, leafPidFile, midPidFile],
        {
          cwd: lockedDir,
          shell: false,
          windowsHide: true,
          detached: !isWindows,
          stdio: "ignore",
        },
      );
      if (child.pid !== undefined) {
        cleanupPids.push(child.pid);
      }
      return { index, lockedDir, leafPidFile, midPidFile, child };
    });

    const settledWorkers = await Promise.all(
      workers.map(async (worker) => {
        const [midPidText, leafPidText] = await Promise.all([
          waitForFileContent(worker.midPidFile, 15_000),
          waitForFileContent(worker.leafPidFile, 15_000),
        ]);
        const midPid = Number(midPidText);
        const leafPid = Number(leafPidText);
        expect(Number.isInteger(midPid) && midPid > 0).toBe(true);
        expect(Number.isInteger(leafPid) && leafPid > 0).toBe(true);
        cleanupPids.push(leafPid, midPid);
        expect(isPidAlive(leafPid)).toBe(true);
        return { ...worker, midPid, leafPid };
      }),
    );

    await Promise.all(settledWorkers.map((worker) => killProcessTree(worker.child)));

    const immediateAliveLeaves: number[] = [];
    const rmErrors: string[] = [];
    for (const worker of settledWorkers) {
      if (isPidAlive(worker.leafPid)) {
        immediateAliveLeaves.push(worker.leafPid);
      }
      try {
        fs.rmSync(worker.lockedDir, { recursive: true, force: true });
      } catch (error: unknown) {
        rmErrors.push(`wt-${String(worker.index)}: ${String(error)}`);
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
    const delayedAliveLeaves = settledWorkers
      .filter((worker) => isPidAlive(worker.leafPid))
      .map((worker) => worker.leafPid);
    const delayedAliveMiddles = settledWorkers
      .filter((worker) => isPidAlive(worker.midPid))
      .map((worker) => worker.midPid);

    expect(immediateAliveLeaves).toEqual([]);
    expect(delayedAliveLeaves).toEqual([]);
    expect(delayedAliveMiddles).toEqual([]);
    expect(rmErrors).toEqual([]);
    for (const worker of settledWorkers) {
      expect(fs.existsSync(worker.lockedDir)).toBe(false);
    }
  });

  it("powershell.exe fallback avoids Get-CimInstance and terminates a real 3-layer tree under restricted tokens", async () => {
    const tempDir = createTempDir();
    const lockedDir = path.join(tempDir, "ps-fallback-cwd");
    fs.mkdirSync(lockedDir, { recursive: true });
    const leafScriptPath = path.join(tempDir, "ps-leaf.cjs");
    const rootScriptPath = path.join(tempDir, "ps-root.cjs");
    const leafPidFile = path.join(tempDir, "ps-leaf.pid");
    const midPidFile = path.join(tempDir, "ps-mid.pid");

    const capturedRequests: WindowsKillHelperRequest[] = [];
    const fakeChild = { pid: 73312, kill: vi.fn(() => true) } as unknown as ChildProcess;
    await killProcessTree(fakeChild, {
      platform: "win32",
      runWindowsHelper: async (request) => {
        capturedRequests.push(request);
        if (request.executable === "pwsh") {
          return {
            ok: false,
            exitCode: null,
            timedOut: false,
            stderr: "",
            errorCode: "ENOENT",
          };
        }
        if (request.executable === "powershell.exe") {
          return { ok: true, exitCode: 0, timedOut: false, stderr: "" };
        }
        return { ok: false, exitCode: 1, timedOut: false, stderr: "access denied" };
      },
    });

    const pwshCommand = capturedRequests[1]?.args.join(" ") ?? "";
    const powershellCommand = capturedRequests[2]?.args.join(" ") ?? "";
    expect(powershellCommand).not.toContain("Get-CimInstance");
    expect(powershellCommand).toContain("CreateToolhelp32Snapshot");
    expect(powershellCommand).toContain("TerminateProcess");
    expect(powershellCommand).toContain("WaitForSingleObject");
    expect(powershellCommand).toBe(pwshCommand);

    if (process.platform !== "win32") {
      return;
    }

    fs.writeFileSync(
      leafScriptPath,
      [
        "const fs = require('node:fs');",
        "fs.writeFileSync(process.argv[2], String(process.pid));",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      rootScriptPath,
      [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "const lockedDir = process.argv[2];",
        "const leafScript = process.argv[3];",
        "const leafPidFile = process.argv[4];",
        "const midPidFile = process.argv[5];",
        "const middle = spawn('\"' + process.execPath + '\" \"' + leafScript + '\" \"' + leafPidFile + '\"', { cwd: lockedDir, shell: true, windowsHide: true, stdio: 'pipe' });",
        "if (middle.pid !== undefined) { fs.writeFileSync(midPidFile, String(middle.pid)); }",
        "middle.on('exit', (code) => process.exit(code ?? 0));",
      ].join("\n"),
      "utf8",
    );

    const child = spawn(
      process.execPath,
      [rootScriptPath, lockedDir, leafScriptPath, leafPidFile, midPidFile],
      {
        cwd: lockedDir,
        shell: false,
        windowsHide: true,
        stdio: "ignore",
      },
    );
    if (child.pid !== undefined) {
      cleanupPids.push(child.pid);
    }

    const midPid = Number(await waitForFileContent(midPidFile, 10_000));
    const leafPid = Number(await waitForFileContent(leafPidFile, 10_000));
    cleanupPids.push(leafPid, midPid);
    expect(isPidAlive(leafPid)).toBe(true);

    let powershellRan = false;
    let powershellHelperResult: WindowsKillHelperResult | undefined;
    await killProcessTree(child, {
      platform: "win32",
      runWindowsHelper: async (request) => {
        if (request.executable.toLowerCase().includes("taskkill")) {
          return { ok: false, exitCode: 1, timedOut: false, stderr: "ERROR: access denied" };
        }
        if (request.executable === "pwsh") {
          return {
            ok: false,
            exitCode: null,
            timedOut: false,
            stderr: "",
            errorCode: "ENOENT",
          };
        }
        powershellRan = true;
        powershellHelperResult = await runWindowsKillHelper(request);
        return powershellHelperResult;
      },
    });

    expect(powershellRan).toBe(true);
    expect(powershellHelperResult?.timedOut, JSON.stringify(powershellHelperResult)).toBe(false);
    expect(isPidAlive(leafPid)).toBe(false);
    expect(isPidAlive(midPid)).toBe(false);
    expect(() => fs.rmSync(lockedDir, { recursive: true, force: true })).not.toThrow();
    expect(fs.existsSync(lockedDir)).toBe(false);
  });
});
