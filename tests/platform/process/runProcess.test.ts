import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runProcess } from "../../../src/platform/process/runProcess.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-mcp-proc-test-"));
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

async function waitForPidExit(pid: number, maxWaitMs: number): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !isPidAlive(pid);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("platform/process runProcess", () => {
  it("captures stdout, stderr, and non-zero exit codes without throwing", async () => {
    const result = await runProcess({
      command: process.execPath,
      args: [
        "-e",
        "process.stdout.write('hello-out'); process.stderr.write('hello-err'); process.exit(7);",
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.exitCode).toBe(7);
    expect(result.value.stdout).toBe("hello-out");
    expect(result.value.stderr).toBe("hello-err");
    expect(result.value.timedOut).toBe(false);
    expect(result.value.aborted).toBe(false);
    expect(result.value.outputTruncated).toBe(false);
    expect(result.value.terminationReason).toBe("completed");
  });

  it("terminates the entire process tree including grandchildren on timeout", async () => {
    const tempDir = createTempDir();
    const pidFile = path.join(tempDir, "grandchild.pid");
    const script = [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "fs.writeFileSync(process.argv[1], String(child.pid));",
      "setInterval(() => {}, 1000);",
    ].join(" ");

    const result = await runProcess({
      command: process.execPath,
      args: ["-e", script, pidFile],
      timeoutMs: 400,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.timedOut).toBe(true);
    expect(result.value.aborted).toBe(false);
    expect(result.value.terminationReason).toBe("timed_out");

    expect(fs.existsSync(pidFile)).toBe(true);
    const grandchildPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
    const exited = await waitForPidExit(grandchildPid, 3_000);
    expect(exited).toBe(true);
  });

  it("terminates running process when AbortSignal fires and rejects pre-aborted signals", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const immediateResult = await runProcess({
      command: process.execPath,
      args: ["-e", "process.stdout.write('should-not-run')"],
      signal: preAborted.signal,
    });
    expect(immediateResult.ok).toBe(false);
    if (!immediateResult.ok) {
      expect(immediateResult.error.code).toBe("ALREADY_ABORTED");
    }

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);

    const runningResult = await runProcess({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      signal: controller.signal,
      timeoutMs: 10_000,
    });

    expect(runningResult.ok).toBe(true);
    if (!runningResult.ok) {
      return;
    }
    expect(runningResult.value.aborted).toBe(true);
    expect(runningResult.value.timedOut).toBe(false);
    expect(runningResult.value.terminationReason).toBe("aborted");
  });

  it("enforces independent stdout and stderr byte limits and sets truncation flags", async () => {
    const result = await runProcess({
      command: process.execPath,
      args: [
        "-e",
        "process.stdout.write('A'.repeat(200)); process.stderr.write('B'.repeat(20));",
      ],
      maxStdoutBytes: 64,
      maxStderrBytes: 64,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(Buffer.byteLength(result.value.stdout, "utf8")).toBe(64);
    expect(result.value.stdoutTruncated).toBe(true);
    expect(result.value.stderr).toBe("B".repeat(20));
    expect(result.value.stderrTruncated).toBe(false);
    expect(result.value.outputTruncated).toBe(true);
  });

  it("passes shell metacharacters literally without shell interpretation", async () => {
    const trickyArg = "hello & echo INJECTED | $(whoami) ; > /tmp/nope %PATH%";
    const result = await runProcess({
      command: process.execPath,
      args: ["-e", "process.stdout.write(process.argv[1])", trickyArg],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.exitCode).toBe(0);
    expect(result.value.stdout).toBe(trickyArg);
  });

  it("isolates child environment to minimal whitelist and does not leak parent secrets", async () => {
    const secretKey = "REFACT_MCP_TEST_SECRET_TOKEN";
    const previous = process.env[secretKey];
    process.env[secretKey] = "super-secret-value-12345";

    try {
      const result = await runProcess({
        command: process.execPath,
        args: ["-e", "process.stdout.write(JSON.stringify(process.env))"],
        envOverrides: { EXPLICIT_FLAG: "enabled" },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      const childEnv = JSON.parse(result.value.stdout) as Record<string, string>;
      expect(childEnv[secretKey]).toBeUndefined();
      expect(childEnv["EXPLICIT_FLAG"]).toBe("enabled");
    } finally {
      if (previous === undefined) {
        delete process.env[secretKey];
      } else {
        process.env[secretKey] = previous;
      }
    }
  });
});
