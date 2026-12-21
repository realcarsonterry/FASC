import crypto from "node:crypto";
import fs from "node:fs";
import { getFsErrorCode, retryFsAsync } from "../fs/retryFs.js";
import {
  LockCoordinationUnavailableError,
  assertLocksRootUsableForInspect,
  readLockFileSync,
  tryCreateExclusiveLockFile,
  unlinkLockFileIfOwned,
  writeHeartbeatIfOwned,
} from "./lockFileIo.js";
import {
  DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LOCK_HEARTBEAT_TTL_MS,
  classifyLockRecord,
  defaultIsPidAlive,
  isSameLockRecord,
} from "./lockRecordClassifier.js";
import type { FileLockInspection } from "./lockRecordClassifier.js";
import { resolveLocksRootDir, resolveRepoLockFilePath } from "./stateDirectory.js";

export { LockCoordinationUnavailableError } from "./lockFileIo.js";
export {
  DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LOCK_HEARTBEAT_TTL_MS,
  classifyLockRecord,
  defaultIsPidAlive,
  isLockRecordOwnedBy,
  isSameLockRecord,
} from "./lockRecordClassifier.js";
export type {
  FileLockInspection,
  FileLockRecord,
  FileLockStatus,
} from "./lockRecordClassifier.js";

export interface FileRepoWriteLockHandle {
  readonly lockKey: string;
  readonly ownerId: string;
  readonly lockToken: string;
  release(): Promise<void>;
}

export interface FileRepoWriteLock {
  tryAcquire(canonicalRepoRoot: string, ownerId: string): FileRepoWriteLockHandle | null;
  inspect(canonicalRepoRoot: string): FileLockInspection;
  forceReleaseStale(canonicalRepoRoot: string): Promise<boolean>;
}

export interface FileRepoWriteLockOptions {
  readonly coordinationRoot?: string;
  readonly stateRoot?: string;
  readonly heartbeatIntervalMs?: number;
  readonly heartbeatTtlMs?: number;
  readonly now?: () => number;
  readonly isPidAlive?: (pid: number) => boolean;
}

function resolveEffectiveLockRoot(options: FileRepoWriteLockOptions): string {
  const raw = options.coordinationRoot ?? options.stateRoot;
  if (raw === undefined || raw.trim().length === 0) {
    throw new LockCoordinationUnavailableError(
      "Write lock coordination root is empty or unconfigured; refusing to write.",
    );
  }
  return raw;
}

function createHeldLockHandle(params: {
  readonly lockPath: string;
  readonly ownerId: string;
  readonly lockToken: string;
  readonly startedAt: string;
  readonly heartbeatIntervalMs: number;
  readonly now: () => number;
}): FileRepoWriteLockHandle {
  let released = false;
  let ownershipLost = false;
  let inFlightHeartbeat: Promise<void> | null = null;
  let releasePromise: Promise<void> | null = null;

  const timer = setInterval(() => {
    if (released || ownershipLost || inFlightHeartbeat !== null) {
      return;
    }
    const payload = `${JSON.stringify({
      pid: process.pid,
      txId: params.ownerId,
      lockToken: params.lockToken,
      startedAt: params.startedAt,
      heartbeatAt: new Date(params.now()).toISOString(),
    })}\n`;
    const run = writeHeartbeatIfOwned({
      lockPath: params.lockPath,
      ownerId: params.ownerId,
      lockToken: params.lockToken,
      payload,
      isReleased: () => released,
    })
      .then((stillOwned) => {
        if (!stillOwned) {
          ownershipLost = true;
          clearInterval(timer);
        }
      })
      .finally(() => {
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
    lockToken: params.lockToken,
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
        await unlinkLockFileIfOwned(params.lockPath, params.ownerId, params.lockToken);
      })();
      return releasePromise;
    },
  };
}

export function createFileRepoWriteLock(options: FileRepoWriteLockOptions): FileRepoWriteLock {
  const lockRoot = resolveEffectiveLockRoot(options);
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS;
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_LOCK_HEARTBEAT_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const locksRoot = resolveLocksRootDir(lockRoot);

  const inspectImpl = (canonicalRepoRoot: string): FileLockInspection => {
    assertLocksRootUsableForInspect(locksRoot);
    const lockPath = resolveRepoLockFilePath(lockRoot, canonicalRepoRoot);
    const read = readLockFileSync(lockPath);
    if (read.kind === "missing") {
      return { status: "unlocked" };
    }
    if (read.kind === "unknown_owner") {
      return { status: "unknown_owner", detail: read.detail };
    }
    return {
      status: classifyLockRecord(read.record, now(), isPidAlive, heartbeatTtlMs),
      ownerId: read.record.txId,
      pid: read.record.pid,
      ...(read.record.lockToken !== undefined ? { lockToken: read.record.lockToken } : {}),
      startedAt: read.record.startedAt,
      heartbeatAt: read.record.heartbeatAt,
    };
  };

  return {
    tryAcquire(canonicalRepoRoot: string, ownerId: string): FileRepoWriteLockHandle | null {
      const lockPath = resolveRepoLockFilePath(lockRoot, canonicalRepoRoot);
      const startedAt = new Date(now()).toISOString();
      const lockToken = crypto.randomUUID();
      if (!tryCreateExclusiveLockFile(locksRoot, lockPath, ownerId, lockToken, startedAt)) {
        return null;
      }
      return createHeldLockHandle({
        lockPath,
        ownerId,
        lockToken,
        startedAt,
        heartbeatIntervalMs,
        now,
      });
    },
    inspect: inspectImpl,
    async forceReleaseStale(canonicalRepoRoot: string): Promise<boolean> {
      assertLocksRootUsableForInspect(locksRoot);
      const lockPath = resolveRepoLockFilePath(lockRoot, canonicalRepoRoot);
      const read = readLockFileSync(lockPath);
      if (read.kind !== "valid") {
        return false;
      }
      if (classifyLockRecord(read.record, now(), isPidAlive, heartbeatTtlMs) !== "stale_dead_pid") {
        return false;
      }
      const recheck = readLockFileSync(lockPath);
      if (recheck.kind !== "valid" || !isSameLockRecord(recheck.record, read.record)) {
        return false;
      }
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
