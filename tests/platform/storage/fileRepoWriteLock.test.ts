import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LOCK_COORDINATION_DIR_ENV_VAR,
  LockCoordinationUnavailableError,
  STATE_DIR_ENV_VAR,
  classifyLockRecord,
  createFileRepoWriteLock,
  defaultIsPidAlive,
  resolveLockCoordinationRoot,
  resolveRepoLockFilePath,
} from "../../../src/platform/storage/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("FileRepoWriteLock & classifyLockRecord", () => {
  it("classifies alive, EPERM-alive, ESRCH-dead, and heartbeat-expired PID reuse accurately", () => {
    const nowMs = 1_733_220_050_000;
    const freshRecord = {
      pid: 4242,
      txId: "t_abc",
      startedAt: new Date(nowMs - 5_000).toISOString(),
      heartbeatAt: new Date(nowMs - 2_000).toISOString(),
    };
    const expiredRecord = {
      pid: 4242,
      txId: "t_old",
      startedAt: new Date(nowMs - 120_000).toISOString(),
      heartbeatAt: new Date(nowMs - 60_000).toISOString(),
    };

    expect(classifyLockRecord(freshRecord, nowMs, () => true, 30_000)).toBe("active");
    expect(classifyLockRecord(freshRecord, nowMs, () => false, 30_000)).toBe("stale_dead_pid");
    expect(classifyLockRecord(expiredRecord, nowMs, () => true, 30_000)).toBe("stale_dead_pid");

    const epermErr = Object.assign(new Error("Operation not permitted"), { code: "EPERM" });
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
      throw epermErr;
    });
    expect(defaultIsPidAlive(9999)).toBe(true);

    const esrchErr = Object.assign(new Error("No such process"), { code: "ESRCH" });
    killSpy.mockImplementation(() => {
      throw esrchErr;
    });
    expect(defaultIsPidAlive(9999)).toBe(false);
  });

  it("blocks across OS processes while alive, never recreates after release, and detects SIGKILL stale lock", async () => {
    const stateRoot = makeTempDir("refact-lock-state-");
    const repoRoot = makeTempDir("refact-lock-repo-");
    const lock = createFileRepoWriteLock({ stateRoot, heartbeatIntervalMs: 50, heartbeatTtlMs: 30_000 });
    const lockPath = resolveRepoLockFilePath(stateRoot, repoRoot);

    // 1. Verify heartbeat stops cleanly on release and never rewrites the lock file.
    const localHandle = lock.tryAcquire(repoRoot, "t_local_1");
    expect(localHandle).not.toBeNull();
    expect(lock.tryAcquire(repoRoot, "t_local_2")).toBeNull();
    await new Promise((r) => setTimeout(r, 90));
    await localHandle?.release();
    await localHandle?.release(); // idempotent
    await new Promise((r) => setTimeout(r, 90));
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(lock.inspect(repoRoot).status).toBe("unlocked");

    // 2. Spawn real child process that creates lock file with its own PID and waits until killed.
    const childScript = `
      const fs = require("node:fs");
      const path = require("node:path");
      const lockPath = process.argv[1];
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      const now = new Date().toISOString();
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, txId: "t_child_hold", startedAt: now, heartbeatAt: now }) + "\\n");
      fs.closeSync(fd);
      process.stdout.write("LOCKED\\n");
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ["-e", childScript, lockPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    await new Promise<void>((resolve, reject) => {
      let buf = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        if (buf.includes("LOCKED")) {
          resolve();
        }
      });
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`Child exited early with ${code}`)));
    });

    try {
      expect(lock.tryAcquire(repoRoot, "t_parent")).toBeNull();
      const activeInspection = lock.inspect(repoRoot);
      expect(activeInspection.status).toBe("active");
      expect(activeInspection.pid).toBe(child.pid);
      expect(activeInspection.ownerId).toBe("t_child_hold");
      expect(await lock.forceReleaseStale(repoRoot)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
    }

    // After child is killed, lock must immediately report stale_dead_pid and be force-releasable.
    const staleInspection = lock.inspect(repoRoot);
    expect(staleInspection.status).toBe("stale_dead_pid");
    expect(await lock.forceReleaseStale(repoRoot)).toBe(true);
    expect(lock.inspect(repoRoot).status).toBe("unlocked");

    const acquiredAfterRecovery = lock.tryAcquire(repoRoot, "t_recovered");
    expect(acquiredAfterRecovery).not.toBeNull();
    await acquiredAfterRecovery?.release();
  });

  it("separates coordination lock root from FASC_STATE_DIR and fails closed on unusable roots", () => {
    const osDefault = resolveLockCoordinationRoot({
      environment: {
        platform: "linux",
        env: { [STATE_DIR_ENV_VAR]: "/session/state/a", XDG_STATE_HOME: "/xdg/root" },
        homedir: () => "/home/alice",
      },
    });
    const osDefaultOtherState = resolveLockCoordinationRoot({
      environment: {
        platform: "linux",
        env: { [STATE_DIR_ENV_VAR]: "/session/state/b", XDG_STATE_HOME: "/xdg/root" },
        homedir: () => "/home/alice",
      },
    });
    expect(osDefault).toBe(path.resolve("/xdg/root/fasc"));
    expect(osDefaultOtherState).toBe(osDefault);

    const explicitCoordEnv = resolveLockCoordinationRoot({
      environment: {
        platform: "win32",
        env: {
          [STATE_DIR_ENV_VAR]: "C:\\session-state",
          [LOCK_COORDINATION_DIR_ENV_VAR]: "C:\\isolated-locks",
          LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local",
        },
        homedir: () => "C:\\Users\\alice",
      },
    });
    expect(explicitCoordEnv).toBe(path.resolve("C:\\isolated-locks"));

    // Unusable coordination root (a regular file blocking the directory) must fail closed.
    const tmp = makeTempDir("fasc-lock-unusable-");
    const blockingFile = path.join(tmp, "not-a-dir");
    fs.writeFileSync(blockingFile, "file-blocks-dir\n", "utf8");
    const brokenLock = createFileRepoWriteLock({ coordinationRoot: blockingFile });
    expect(() => brokenLock.tryAcquire(tmp, "t_fail")).toThrow(LockCoordinationUnavailableError);
    expect(() => brokenLock.inspect(tmp)).toThrow(LockCoordinationUnavailableError);
  });

  it("prevents displaced old owner heartbeats or release from clobbering a new owner, and never auto-deletes unknown_owner locks", async () => {
    const coordRoot = makeTempDir("fasc-lock-takeover-");
    const repoRoot = makeTempDir("fasc-lock-takeover-repo-");
    let fakeNow = 1_733_220_000_000;
    const lock = createFileRepoWriteLock({
      coordinationRoot: coordRoot,
      heartbeatIntervalMs: 25,
      heartbeatTtlMs: 100,
      now: () => fakeNow,
    });
    const lockPath = resolveRepoLockFilePath(coordRoot, repoRoot);

    const oldHandle = lock.tryAcquire(repoRoot, "t_old_owner");
    expect(oldHandle).not.toBeNull();
    expect(oldHandle?.lockToken.length).toBeGreaterThan(0);

    // Advance past TTL and simulate legitimate takeover by a new owner with a fresh lockToken.
    fakeNow += 500;
    expect(lock.inspect(repoRoot).status).toBe("stale_dead_pid");
    expect(await lock.forceReleaseStale(repoRoot)).toBe(true);

    const newHandle = lock.tryAcquire(repoRoot, "t_new_owner");
    expect(newHandle).not.toBeNull();
    expect(newHandle?.lockToken).not.toBe(oldHandle?.lockToken);

    // Wait several heartbeat intervals so old owner's delayed timer fires.
    await new Promise((r) => setTimeout(r, 90));
    const inspectionAfterHb = lock.inspect(repoRoot);
    expect(inspectionAfterHb.status).toBe("active");
    expect(inspectionAfterHb.ownerId).toBe("t_new_owner");
    expect(inspectionAfterHb.lockToken).toBe(newHandle?.lockToken);

    // Old owner calling release() MUST NOT delete new owner's lock.
    await oldHandle?.release();
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(lock.inspect(repoRoot).ownerId).toBe("t_new_owner");

    await newHandle?.release();
    expect(fs.existsSync(lockPath)).toBe(false);

    // Unknown/foreign lock file must be reported as unknown_owner even past TTL and NEVER auto-deleted.
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, "FOREIGN_UNKNOWN_LOCK_CONTENT\n", "utf8");
    fakeNow += 120_000;
    expect(lock.inspect(repoRoot).status).toBe("unknown_owner");
    expect(lock.tryAcquire(repoRoot, "t_blocked")).toBeNull();
    expect(await lock.forceReleaseStale(repoRoot)).toBe(false);
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(fs.readFileSync(lockPath, "utf8")).toBe("FOREIGN_UNKNOWN_LOCK_CONTENT\n");
  });
});
