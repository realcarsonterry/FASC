import type {
  RepoWriteLockHandle,
  RepoWriteLockInspection,
  RepoWriteLockPort,
  RepoWriteLockStatus,
} from "./domain/transactionTypes.js";

export type {
  RepoWriteLockHandle,
  RepoWriteLockInspection,
  RepoWriteLockPort,
  RepoWriteLockStatus,
};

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
