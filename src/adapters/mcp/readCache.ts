import type { WorkspaceRevision } from "../../modules/workspace/public.js";

export const DEFAULT_READ_CACHE_MAX_ENTRIES = 64;

export interface ReadCacheKey {
  readonly workspaceKey: string;
  readonly revisionFingerprint: string;
  readonly projectKey: string;
  readonly scope: string;
  /** Language-owned fact-context digest; different contexts must never cross-read. */
  readonly analysisContextFingerprint?: string;
}

export interface ReadCacheStats {
  readonly size: number;
  readonly maxEntries: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly invalidations: number;
  readonly bypasses: number;
}

export interface McpReadCache {
  get<T>(key: ReadCacheKey): T | undefined;
  set<T>(key: ReadCacheKey, value: T): void;
  invalidateWorkspace(workspaceKey: string): number;
  clear(): void;
  recordBypass(): void;
  getStats(): ReadCacheStats;
}

interface CacheEntry {
  readonly workspaceKey: string;
  readonly value: unknown;
}

function serializeKey(key: ReadCacheKey): string {
  const contextFingerprint = key.analysisContextFingerprint ?? "";
  return `${key.workspaceKey}\u0000${key.revisionFingerprint}\u0000${key.projectKey}\u0000${key.scope}\u0000${contextFingerprint}`;
}

export function deriveRevisionFingerprint(revision: WorkspaceRevision): string | null {
  if (revision.kind === "git") {
    if (revision.dirty) {
      return null;
    }
    const branch = revision.branch === undefined ? "" : ":" + JSON.stringify(revision.branch);
    return "git:" + revision.value + branch;
  }
  return `content:${revision.value}`;
}

// Content revisions cover source inputs only. Inventory and contract scans also
// consume files outside that set, so new operations default to bypassing reuse.
export function deriveReadFingerprint(revision: WorkspaceRevision, scope: string): string | null {
  if (revision.kind === "content-hash") {
    const [operation] = scope.split(":", 1);
    if (operation !== "listSymbols" && operation !== "findReferences" && operation !== "getRefactorSlice") {
      return null;
    }
  }
  return deriveRevisionFingerprint(revision);
}

export function buildCanonicalCacheScope(
  operation: string,
  params?: Readonly<Record<string, unknown>>,
): string {
  if (params === undefined) {
    return operation;
  }
  const definedEntries = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

  if (definedEntries.length === 0) {
    return operation;
  }
  return `${operation}:${JSON.stringify(Object.fromEntries(definedEntries))}`;
}

export function createMcpReadCache(maxEntries: number = DEFAULT_READ_CACHE_MAX_ENTRIES): McpReadCache {
  const boundedMax = Number.isInteger(maxEntries) && maxEntries >= 1
    ? maxEntries
    : DEFAULT_READ_CACHE_MAX_ENTRIES;

  const store = new Map<string, CacheEntry>();
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let invalidations = 0;
  let bypasses = 0;

  return {
    get<T>(key: ReadCacheKey): T | undefined {
      const compositeKey = serializeKey(key);
      const entry = store.get(compositeKey);
      if (entry === undefined) {
        misses += 1;
        return undefined;
      }
      store.delete(compositeKey);
      store.set(compositeKey, entry);
      hits += 1;
      return entry.value as T;
    },

    set<T>(key: ReadCacheKey, value: T): void {
      const compositeKey = serializeKey(key);
      if (store.has(compositeKey)) {
        store.delete(compositeKey);
      } else if (store.size >= boundedMax) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) {
          store.delete(oldestKey);
          evictions += 1;
        }
      }
      store.set(compositeKey, { workspaceKey: key.workspaceKey, value });
    },

    invalidateWorkspace(workspaceKey: string): number {
      let removed = 0;
      for (const [compositeKey, entry] of store.entries()) {
        if (entry.workspaceKey === workspaceKey) {
          store.delete(compositeKey);
          removed += 1;
        }
      }
      invalidations += removed;
      return removed;
    },

    clear(): void {
      store.clear();
    },

    recordBypass(): void {
      bypasses += 1;
    },

    getStats(): ReadCacheStats {
      return {
        size: store.size,
        maxEntries: boundedMax,
        hits,
        misses,
        evictions,
        invalidations,
        bypasses,
      };
    },
  };
}
