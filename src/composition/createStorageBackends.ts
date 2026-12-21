import { createInMemoryRepoWriteLock } from "../modules/sandbox/public.js";
import type { RepoWriteLockPort, SandboxManagerOptions } from "../modules/sandbox/public.js";
import {
  DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES,
  DEFAULT_FILE_EVIDENCE_MAX_ENTRIES,
  createFileAnalysisSnapshotCache,
  createFileAtomicRecordStore,
  createFileRepoWriteLock,
  createInMemoryAnalysisSnapshotCache,
  resolveLockCoordinationRoot,
  resolveStateRoot,
} from "../platform/storage/index.js";
import type { StateDirectoryEnvironment } from "../platform/storage/index.js";
import {
  DEFAULT_EVIDENCE_LIST_LIMIT,
  MAX_EVIDENCE_LIST_LIMIT,
  createInMemoryEvidenceStore,
  isValidEvidenceRecord,
  sanitizeEvidenceRecord,
  toEvidenceSummaryItem,
} from "../workflows/evidence/index.js";
import type {
  EvidenceStorePort,
  EvidenceSummaryItem,
  InMemoryEvidenceStoreOptions,
  RefactorEvidenceRecord,
} from "../workflows/evidence/index.js";
import { isValidCachedProjectAnalysisSnapshot } from "../workflows/shared/analysisSnapshotCachePort.js";
import type {
  AnalysisSnapshotCachePort,
  CachedProjectAnalysisSnapshot,
} from "../workflows/shared/analysisSnapshotCachePort.js";

export type ApplicationStorageMode = "file" | "memory";

export interface StorageBackendOptions {
  readonly storageMode?: ApplicationStorageMode;
  readonly stateRoot?: string;
  readonly lockCoordinationRoot?: string;
  readonly storageEnvironment?: StateDirectoryEnvironment;
  readonly maxEvidenceEntries?: number;
  readonly maxAnalysisCacheEntries?: number;
  readonly sandboxOptions?: SandboxManagerOptions;
  readonly evidenceStoreOptions?: InMemoryEvidenceStoreOptions;
}

function createEvidenceBucketKey(record: RefactorEvidenceRecord): string {
  if (record.workspaceId === null) {
    return "_unscoped";
  }
  const stripped = record.workspaceId.startsWith("ws_")
    ? record.workspaceId.slice(3)
    : record.workspaceId;
  return stripped.length > 0 ? stripped : "_unscoped";
}

function createFileEvidenceStoreAdapter(
  stateRoot: string,
  maxEntries: number,
): EvidenceStorePort {
  const fileStore = createFileAtomicRecordStore<RefactorEvidenceRecord, EvidenceSummaryItem>({
    stateRoot,
    maxEntries,
    defaultLimit: DEFAULT_EVIDENCE_LIST_LIMIT,
    maxLimit: MAX_EVIDENCE_LIST_LIMIT,
    getRecordId: (r) => r.evidenceId,
    getBucketKey: createEvidenceBucketKey,
    getCreatedAtMs: (r) => {
      const parsed = Date.parse(r.createdAt);
      return Number.isFinite(parsed) ? parsed : Date.now();
    },
    sanitize: (r) => sanitizeEvidenceRecord(r),
    validate: isValidEvidenceRecord,
    toSummary: toEvidenceSummaryItem,
  });
  return {
    save: (record) => fileStore.save(record),
    getById: (evidenceId) => fileStore.getById(evidenceId),
    listSummary: (input) => fileStore.listSummary(input),
  };
}

function resolveAppStateRoot(opts: StorageBackendOptions): string {
  const rootOptions: {
    stateRoot?: string;
    environment?: StateDirectoryEnvironment;
  } = {};
  if (opts.stateRoot !== undefined) {
    rootOptions.stateRoot = opts.stateRoot;
  }
  if (opts.storageEnvironment !== undefined) {
    rootOptions.environment = opts.storageEnvironment;
  }
  return resolveStateRoot(rootOptions);
}

function resolveAppLockCoordinationRoot(opts: StorageBackendOptions): string {
  const rootOptions: {
    coordinationRoot?: string;
    environment?: StateDirectoryEnvironment;
  } = {};
  if (opts.lockCoordinationRoot !== undefined) {
    rootOptions.coordinationRoot = opts.lockCoordinationRoot;
  }
  if (opts.storageEnvironment !== undefined) {
    rootOptions.environment = opts.storageEnvironment;
  }
  return resolveLockCoordinationRoot(rootOptions);
}

function createSnapshotCacheAdapter(
  cache: ReturnType<typeof createFileAnalysisSnapshotCache<CachedProjectAnalysisSnapshot>>,
): AnalysisSnapshotCachePort {
  return {
    get: (key) => cache.get(key),
    set: (key, snapshot) => cache.set(key, snapshot),
    invalidateWorkspace: (workspaceId) => cache.invalidateRepo(workspaceId),
  };
}

export function createStorageBackends(options?: StorageBackendOptions): {
  readonly evidenceStore: EvidenceStorePort;
  readonly repoWriteLock: RepoWriteLockPort;
  readonly analysisSnapshotCache: AnalysisSnapshotCachePort;
} {
  const opts = options ?? {};
  const customLock = opts.sandboxOptions?.repoWriteLock;
  const maxCacheEntries = opts.maxAnalysisCacheEntries ?? DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES;
  if (opts.storageMode === "memory") {
    return {
      evidenceStore: createInMemoryEvidenceStore(opts.evidenceStoreOptions),
      repoWriteLock: customLock ?? createInMemoryRepoWriteLock(),
      analysisSnapshotCache: createSnapshotCacheAdapter(
        createInMemoryAnalysisSnapshotCache<CachedProjectAnalysisSnapshot>(maxCacheEntries),
      ),
    };
  }

  const stateRoot = resolveAppStateRoot(opts);
  const coordinationRoot = resolveAppLockCoordinationRoot(opts);
  const maxEntries =
    opts.maxEvidenceEntries ??
    opts.evidenceStoreOptions?.maxEntries ??
    DEFAULT_FILE_EVIDENCE_MAX_ENTRIES;

  return {
    evidenceStore: createFileEvidenceStoreAdapter(stateRoot, maxEntries),
    repoWriteLock: customLock ?? createFileRepoWriteLock({ coordinationRoot }),
    analysisSnapshotCache: createSnapshotCacheAdapter(
      createFileAnalysisSnapshotCache<CachedProjectAnalysisSnapshot>({
        stateRoot,
        maxEntries: maxCacheEntries,
        validate: isValidCachedProjectAnalysisSnapshot,
      }),
    ),
  };
}
