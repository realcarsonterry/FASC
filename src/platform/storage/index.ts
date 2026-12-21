export {
  ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION,
  DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES,
  computeAnalysisCacheKeyHash,
  computeConfigFingerprintHash,
  createFileAnalysisSnapshotCache,
  createInMemoryAnalysisSnapshotCache,
  deriveCacheRepoHash,
} from "./analysisSnapshotCache.js";
export type {
  AnalysisSnapshotCache,
  AnalysisSnapshotCacheKey,
  FileAnalysisSnapshotCacheOptions,
} from "./analysisSnapshotCache.js";
export {
  CorruptStorageRecordError,
  DEFAULT_FILE_EVIDENCE_MAX_ENTRIES,
  createFileAtomicRecordStore,
  isSafeRecordFileSegment,
} from "./fileEvidenceStore.js";
export type {
  FileAtomicRecordListInput,
  FileAtomicRecordPage,
  FileAtomicRecordStore,
  FileAtomicRecordStoreOptions,
} from "./fileEvidenceStore.js";
export {
  DEFAULT_LOCK_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LOCK_HEARTBEAT_TTL_MS,
  LockCoordinationUnavailableError,
  classifyLockRecord,
  createFileRepoWriteLock,
  defaultIsPidAlive,
  isLockRecordOwnedBy,
  isSameLockRecord,
} from "./fileRepoWriteLock.js";
export type {
  FileLockInspection,
  FileLockRecord,
  FileLockStatus,
  FileRepoWriteLock,
  FileRepoWriteLockHandle,
  FileRepoWriteLockOptions,
} from "./fileRepoWriteLock.js";
export {
  LOCK_COORDINATION_DIR_ENV_VAR,
  STATE_DIR_ENV_VAR,
  computeRepoHash,
  resolveCacheRootDir,
  resolveEvidenceRootDir,
  resolveLockCoordinationRoot,
  resolveLocksRootDir,
  resolveRepoCacheDir,
  resolveRepoEvidenceDir,
  resolveRepoLockFilePath,
  resolveStateRoot,
} from "./stateDirectory.js";
export type {
  ResolveLockCoordinationRootOptions,
  ResolveStateRootOptions,
  StateDirectoryEnvironment,
} from "./stateDirectory.js";
