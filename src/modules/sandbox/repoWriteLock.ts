export interface RepoWriteLockHandle {
  readonly lockKey: string;
  readonly ownerId: string;
  release(): void;
}

export interface RepoWriteLockRegistry {
  tryAcquire(canonicalRepoRoot: string, ownerId: string): RepoWriteLockHandle | null;
  getActiveOwner(canonicalRepoRoot: string): string | null;
  isLocked(canonicalRepoRoot: string): boolean;
}

function normalizeRepoLockKey(canonicalRepoRoot: string): string {
  return process.platform === "win32" ? canonicalRepoRoot.toLowerCase() : canonicalRepoRoot;
}

export function createRepoWriteLockRegistry(): RepoWriteLockRegistry {
  const activeLocks = new Map<string, string>();

  return {
    tryAcquire(canonicalRepoRoot: string, ownerId: string): RepoWriteLockHandle | null {
      const lockKey = normalizeRepoLockKey(canonicalRepoRoot);
      if (activeLocks.has(lockKey)) {
        return null;
      }
      activeLocks.set(lockKey, ownerId);

      let released = false;
      return {
        lockKey,
        ownerId,
        release(): void {
          if (released) {
            return;
          }
          released = true;
          if (activeLocks.get(lockKey) === ownerId) {
            activeLocks.delete(lockKey);
          }
        },
      };
    },

    getActiveOwner(canonicalRepoRoot: string): string | null {
      const lockKey = normalizeRepoLockKey(canonicalRepoRoot);
      return activeLocks.get(lockKey) ?? null;
    },

    isLocked(canonicalRepoRoot: string): boolean {
      const lockKey = normalizeRepoLockKey(canonicalRepoRoot);
      return activeLocks.has(lockKey);
    },
  };
}
