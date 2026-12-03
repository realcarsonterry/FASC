import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getFsErrorCode, retryFsAsync } from "../fs/retryFs.js";
import {
  DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LOCK_HEARTBEAT_TTL_MS,
  classifyLockRecord,
  defaultIsPidAlive,
  isValidLockRecord,
} from "./lockRecordClassifier.js";
import type { FileLockInspection, FileLockRecord } from "./lockRecordClassifier.js";
import { resolveLocksRootDir, resolveRepoLockFilePath } from "./stateDirectory.js";

export {
  DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LOCK_HEARTBEAT_TTL_MS,
  classifyLockRecord,
  defaultIsPidAlive,
} from "./lockRecordClassifier.js";
export type {
  FileLockInspection,
  FileLockRecord,
  FileLockStatus,
} from "./lockRecordClassifier.js";

export interface FileRepoWriteLockHandle {
  readonly lockKey: string;
  readonly ownerId: string;
  release(): Promise<void>;
}

export interface FileRepoWriteLock {
  tryAcquire(canonicalRepoRoot: string, ownerId: string): FileRepoWriteLockHandle | null;
  inspect(canonicalRepoRoot: string): FileLockInspection;
  forceReleaseStale(canonicalRepoRoot: string): Promise<boolean>;
}

export interface FileRepoWriteLockOptions {
  readonly stateRoot: string;
  readonly heartbeatIntervalMs?: number;
  readonly heartbeatTtlMs?: number;
  readonly now?: () => number;
  readonly isPidAlive?: (pid: number) => boolean;
}

function readLockFileSync(lockPath: string):
  | { readonly kind: "missing" }
  | { readonly kind: "valid"; readonly record: FileLockRecord }
  | { readonly kind: "corrupt"; readonly mtimeMs: number } {
  let content: string;
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(lockPath).mtimeMs;
    content = fs.readFileSync(lockPath, "utf8");
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "ENOENT") {
      return { kind: "missing" };
    }
    return { kind: "corrupt", mtimeMs: Date.now() };
  }
  try {
    const parsed: unknown = JSON.parse(content);
    if (isValidLockRecord(parsed)) {
      return { kind: "valid", record: parsed };
    }
  } catch {
    // Fall through to corrupt classification.
  }
  return { kind: "corrupt", mtimeMs };
}

async function unlinkIfOwned(lockPath: string, ownerId: string): Promise<void> {
  const current = readLockFileSync(lockPath);
  if (current.kind === "missing" || (current.kind === "valid" && current.record.txId !== ownerId)) {
    return;
  }
  try {
    await retryFsAsync(() => fs.promises.unlink(lockPath));
  } catch (error: unknown) {
    if (getFsErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

async function writeHeartbeatAtomically(
  lockPath: string,
  payload: string,
  isReleased: () => boolean,
): Promise<void> {
  if (isReleased()) {
    return;
  }
  const tempPath = path.join(
    path.dirname(lockPath),
    `.${path.basename(lockPath)}.${process.pid}-${crypto.randomBytes(4).toString("hex")}.hb`,
  );
  try {
    await fs.promises.writeFile(tempPath, payload, { encoding: "utf8", flag: "wx" });
    if (isReleased()) {
      await fs.promises.unlink(tempPath).catch(() => undefined);
      return;
    }
    await fs.promises.rename(tempPath, lockPath);
  } catch {
    await fs.promises.unlink(tempPath).catch(() => undefined);
  }
}

function createHeldLockHandle(params: {
  readonly lockPath: string;
  readonly ownerId: string;
  readonly startedAt: string;
  readonly heartbeatIntervalMs: number;
  readonly now: () => number;
}): FileRepoWriteLockHandle {
  let released = false;
  let inFlightHeartbeat: Promise<void> | null = null;
  let releasePromise: Promise<void> | null = null;

  const timer = setInterval(() => {
    if (released || inFlightHeartbeat !== null) {
      return;
    }
    const payload = `${JSON.stringify({
      pid: process.pid,
      txId: params.ownerId,
      startedAt: params.startedAt,
      heartbeatAt: new Date(params.now()).toISOString(),
    })}\n`;
    const run = writeHeartbeatAtomically(params.lockPath, payload, () => released).finally(() => {
      if (inFlightHeartbeat === run) {
        inFlightHeartbeat = null;
      }
    });
    inFlightHeartbeat = run;
  }, params.heartbeatIntervalMs);
  timer.unref();

  return {
    lockKey: params.lockPath,
    ownerId: params.ownerId,
    release(): Promise<void> {
      if (releasePromise !== null) {
        return releasePromise;
      }
      released = true;
      clearInterval(timer);
      releasePromise = (async () => {
        if (inFlightHeartbeat !== null) {
          await inFlightHeartbeat.catch(() => undefined);
        }
        await unlinkIfOwned(params.lockPath, params.ownerId);
      })();
      return releasePromise;
    },
  };
}

function tryCreateExclusiveLockFile(
  locksRoot: string,
  lockPath: string,
  ownerId: string,
  startedAt: string,
): boolean {
  fs.mkdirSync(locksRoot, { recursive: true });
  const record: FileLockRecord = {
    pid: process.pid,
    txId: ownerId,
    startedAt,
    heartbeatAt: startedAt,
  };
  let fd: number;
  try {
    fd = fs.openSync(lockPath, "wx");
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "EEXIST") {
      return false;
    }
    throw error;
  }
  try {
    fs.writeFileSync(fd, `${JSON.stringify(record)}\n`, "utf8");
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

export function createFileRepoWriteLock(options: FileRepoWriteLockOptions): FileRepoWriteLock {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS;
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_LOCK_HEARTBEAT_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const locksRoot = resolveLocksRootDir(options.stateRoot);

  const inspectImpl = (canonicalRepoRoot: string): FileLockInspection => {
    const lockPath = resolveRepoLockFilePath(options.stateRoot, canonicalRepoRoot);
    const read = readLockFileSync(lockPath);
    if (read.kind === "missing") {
      return { status: "unlocked" };
    }
    if (read.kind === "corrupt") {
      return now() - read.mtimeMs > heartbeatTtlMs
        ? { status: "stale_dead_pid" }
        : { status: "active" };
    }
    return {
      status: classifyLockRecord(read.record, now(), isPidAlive, heartbeatTtlMs),
      ownerId: read.record.txId,
      pid: read.record.pid,
      startedAt: read.record.startedAt,
      heartbeatAt: read.record.heartbeatAt,
    };
  };

  return {
    tryAcquire(canonicalRepoRoot: string, ownerId: string): FileRepoWriteLockHandle | null {
      const lockPath = resolveRepoLockFilePath(options.stateRoot, canonicalRepoRoot);
      const startedAt = new Date(now()).toISOString();
      if (!tryCreateExclusiveLockFile(locksRoot, lockPath, ownerId, startedAt)) {
        return null;
      }
      return createHeldLockHandle({ lockPath, ownerId, startedAt, heartbeatIntervalMs, now });
    },
    inspect: inspectImpl,
    async forceReleaseStale(canonicalRepoRoot: string): Promise<boolean> {
      if (inspectImpl(canonicalRepoRoot).status !== "stale_dead_pid") {
        return false;
      }
      const lockPath = resolveRepoLockFilePath(options.stateRoot, canonicalRepoRoot);
      try {
        await retryFsAsync(() => fs.promises.unlink(lockPath));
        return true;
      } catch (error: unknown) {
        if (getFsErrorCode(error) === "ENOENT") {
          return false;
        }
        throw error;
      }
    },
  };
}
