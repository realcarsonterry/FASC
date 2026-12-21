import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type {
  RepoWriteLockHandle,
  RepoWriteLockInspection,
  RepoWriteLockPort,
  RepoWriteLockStatus,
  SandboxError,
} from "./domain/transactionTypes.js";

export type {
  RepoWriteLockHandle,
  RepoWriteLockInspection,
  RepoWriteLockPort,
  RepoWriteLockStatus,
};

const CROSS_VERSION_LOCK_MIGRATION_NOTE =
  "Cross-version mutual exclusion with older fasc releases using legacy lock paths is not supported; stop all active writes before upgrading.";

function mapLockCoordinationError(error: unknown, operation: string): SandboxError {
  const detail =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : `Unable to ${operation} write coordination lock.`;
  return {
    code: "LOCK_COORDINATION_UNAVAILABLE",
    message: `${detail} Refusing to proceed fail-closed while the write lock coordination root is unavailable.`,
  };
}

export function inspectRepoWriteLock(
  lockPort: RepoWriteLockPort,
  canonicalLockIdentity: string,
): Result<RepoWriteLockInspection, SandboxError> {
  try {
    return ok(lockPort.inspect(canonicalLockIdentity));
  } catch (error: unknown) {
    return err(mapLockCoordinationError(error, "inspect"));
  }
}

function buildLockBusyMessage(inspection: RepoWriteLockInspection | null): string {
  if (inspection?.status === "unknown_owner") {
    return `A write lock with unknown owner or unrecognized format blocks this repository and will not be automatically deleted; inspect the coordination lock directory manually. ${CROSS_VERSION_LOCK_MIGRATION_NOTE}`;
  }
  if (inspection?.status === "stale_dead_pid") {
    return `A stale write lock from an exited or expired process is blocking this repository; run 'fasc sandbox recover <workspace> --apply' to recover it safely. ${CROSS_VERSION_LOCK_MIGRATION_NOTE}`;
  }
  return `Another sandbox write transaction is already active for this repository. ${CROSS_VERSION_LOCK_MIGRATION_NOTE}`;
}

export function acquireRepoWriteLock(
  lockPort: RepoWriteLockPort,
  canonicalLockIdentity: string,
  ownerId: string,
): Result<RepoWriteLockHandle, SandboxError> {
  let lockHandle: RepoWriteLockHandle | null;
  try {
    lockHandle = lockPort.tryAcquire(canonicalLockIdentity, ownerId);
  } catch (error: unknown) {
    return err(mapLockCoordinationError(error, "acquire"));
  }
  if (lockHandle !== null) {
    return ok(lockHandle);
  }
  const inspected = inspectRepoWriteLock(lockPort, canonicalLockIdentity);
  return err({
    code: "REPO_WRITE_LOCKED",
    message: buildLockBusyMessage(inspected.ok ? inspected.value : null),
  });
}

export async function forceReleaseStaleRepoLock(
  lockPort: RepoWriteLockPort,
  canonicalLockIdentity: string,
): Promise<Result<boolean, SandboxError>> {
  try {
    return ok(await lockPort.forceReleaseStale(canonicalLockIdentity));
  } catch (error: unknown) {
    return err(mapLockCoordinationError(error, "release stale"));
  }
}

interface ActiveMemoryLock {
  readonly ownerId: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly heartbeatAt: string;
}

function normalizeRepoLockKey(canonicalRepoRoot: string): string {
  return process.platform === "win32" ? canonicalRepoRoot.toLowerCase() : canonicalRepoRoot;
}

export async function safeReleaseLock(handle: RepoWriteLockHandle): Promise<void> {
  try {
    await handle.release();
  } catch {
    // Best-effort lock release must never mask the primary business or rollback error.
  }
}

export function createInMemoryRepoWriteLock(): RepoWriteLockPort {
  const activeLocks = new Map<string, ActiveMemoryLock>();

  return {
    tryAcquire(canonicalRepoRoot: string, ownerId: string): RepoWriteLockHandle | null {
      const lockKey = normalizeRepoLockKey(canonicalRepoRoot);
      if (activeLocks.has(lockKey)) {
        return null;
      }
      const nowIso = new Date().toISOString();
      activeLocks.set(lockKey, {
        ownerId,
        pid: process.pid,
        startedAt: nowIso,
        heartbeatAt: nowIso,
      });

      let released = false;
      return {
        lockKey,
        ownerId,
        async release(): Promise<void> {
          if (released) {
            return;
          }
          released = true;
          if (activeLocks.get(lockKey)?.ownerId === ownerId) {
            activeLocks.delete(lockKey);
          }
        },
      };
    },

    inspect(canonicalRepoRoot: string): RepoWriteLockInspection {
      const lockKey = normalizeRepoLockKey(canonicalRepoRoot);
      const entry = activeLocks.get(lockKey);
      if (entry === undefined) {
        return { status: "unlocked" };
      }
      return {
        status: "active",
        ownerId: entry.ownerId,
        pid: entry.pid,
        startedAt: entry.startedAt,
        heartbeatAt: entry.heartbeatAt,
      };
    },

    async forceReleaseStale(): Promise<boolean> {
      // In-memory locks belong strictly to the current live process and are never stale dead PIDs.
      return false;
    },
  };
}
