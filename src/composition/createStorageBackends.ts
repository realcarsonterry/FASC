import { createInMemoryRepoWriteLock } from "../modules/sandbox/public.js";
import type { RepoWriteLockPort, SandboxManagerOptions } from "../modules/sandbox/public.js";
import {
  DEFAULT_FILE_EVIDENCE_MAX_ENTRIES,
  createFileAtomicRecordStore,
  createFileRepoWriteLock,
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

export type ApplicationStorageMode = "file" | "memory";

export interface StorageBackendOptions {
  readonly storageMode?: ApplicationStorageMode;
  readonly stateRoot?: string;
  readonly storageEnvironment?: StateDirectoryEnvironment;
  readonly maxEvidenceEntries?: number;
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

export function createStorageBackends(options?: StorageBackendOptions): {
  readonly evidenceStore: EvidenceStorePort;
  readonly repoWriteLock: RepoWriteLockPort;
} {
  const opts = options ?? {};
  const customLock = opts.sandboxOptions?.repoWriteLock;
  if (opts.storageMode === "memory") {
    return {
      evidenceStore: createInMemoryEvidenceStore(opts.evidenceStoreOptions),
      repoWriteLock: customLock ?? createInMemoryRepoWriteLock(),
    };
  }

  const stateRoot = resolveAppStateRoot(opts);
  const maxEntries =
    opts.maxEvidenceEntries ??
    opts.evidenceStoreOptions?.maxEntries ??
    DEFAULT_FILE_EVIDENCE_MAX_ENTRIES;

  return {
    evidenceStore: createFileEvidenceStoreAdapter(stateRoot, maxEntries),
    repoWriteLock: customLock ?? createFileRepoWriteLock({ stateRoot }),
  };
}
