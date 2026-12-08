import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import { writeFileAtomicallyInsideBoundaryAsync } from "../fs/atomicWrite.js";
import { getFsErrorCode, retryFsAsync } from "../fs/retryFs.js";
import { createWorkspaceBoundary } from "../fs/workspaceBoundary.js";
import { isSafeRecordFileSegment } from "./recordFileCodec.js";
import { resolveRepoCacheDir } from "./stateDirectory.js";

export const ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION = "1.0" as const;
export const DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES = 64;

export interface AnalysisSnapshotCacheKey {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly revisionFingerprint: string;
  readonly analyzerVersion: string;
  readonly configFingerprintHash: string;
}

export interface AnalysisSnapshotCache<TValue> {
  get(key: AnalysisSnapshotCacheKey): Promise<TValue | null>;
  set(key: AnalysisSnapshotCacheKey, value: TValue): Promise<void>;
  invalidateRepo(workspaceId: string): Promise<number>;
}

export interface FileAnalysisSnapshotCacheOptions<TValue> {
  readonly stateRoot: string;
  readonly maxEntries?: number;
  readonly nowMs?: () => number;
  readonly validate?: (raw: unknown) => raw is TValue;
}

interface StoredCacheEnvelope<TValue> {
  readonly schemaVersion: typeof ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION;
  readonly savedAtMs: number;
  readonly key: AnalysisSnapshotCacheKey;
  readonly value: TValue;
}

interface CacheFileMeta {
  readonly fileName: string;
  readonly absolutePath: string;
  readonly sortTimestampMs: number;
}

const JSON_SUFFIX = ".json";

export function deriveCacheRepoHash(workspaceId: string): string {
  const stripped = workspaceId.startsWith("ws_") ? workspaceId.slice(3) : workspaceId;
  if (isSafeRecordFileSegment(stripped)) {
    return stripped;
  }
  return crypto.createHash("sha256").update(workspaceId, "utf8").digest("hex").slice(0, 16);
}

export function computeAnalysisCacheKeyHash(key: AnalysisSnapshotCacheKey): string {
  const canonical = JSON.stringify([
    key.workspaceId,
    key.projectId,
    key.revisionFingerprint,
    key.analyzerVersion,
    key.configFingerprintHash,
  ]);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 32);
}

export function computeConfigFingerprintHash(parts: readonly string[]): string {
  return crypto.createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex").slice(0, 16);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesCacheKey(rawKey: unknown, expected: AnalysisSnapshotCacheKey): boolean {
  if (!isObjectRecord(rawKey)) return false;
  return (
    rawKey["workspaceId"] === expected.workspaceId &&
    rawKey["projectId"] === expected.projectId &&
    rawKey["revisionFingerprint"] === expected.revisionFingerprint &&
    rawKey["analyzerVersion"] === expected.analyzerVersion &&
    rawKey["configFingerprintHash"] === expected.configFingerprintHash
  );
}

async function unlinkIgnoreMissing(filePath: string): Promise<void> {
  try {
    await retryFsAsync(() => fs.promises.unlink(filePath));
  } catch (error: unknown) {
    if (getFsErrorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

async function readSavedTimestampMs(absolutePath: string): Promise<number> {
  try {
    const raw = await fs.promises.readFile(absolutePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (isObjectRecord(parsed) && typeof parsed["savedAtMs"] === "number" && Number.isFinite(parsed["savedAtMs"])) {
      return parsed["savedAtMs"];
    }
  } catch {
    return 0;
  }
  try {
    const stat = await fs.promises.stat(absolutePath);
    return stat.mtimeMs;
  } catch {
    return 0;
  }
}

async function evictOverflowCacheFiles(repoDir: string, maxEntries: number): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(repoDir, { withFileTypes: true });
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "ENOENT") return;
    throw error;
  }

  const jsonFiles = entries.filter(
    (entry) => entry.isFile() && entry.name.endsWith(JSON_SUFFIX) && !entry.name.startsWith("."),
  );
  if (jsonFiles.length <= maxEntries) return;

  const metas: CacheFileMeta[] = [];
  for (const entry of jsonFiles) {
    const absolutePath = path.join(repoDir, entry.name);
    const sortTimestampMs = await readSavedTimestampMs(absolutePath);
    metas.push({ fileName: entry.name, absolutePath, sortTimestampMs });
  }
  metas.sort((left, right) =>
    left.sortTimestampMs !== right.sortTimestampMs
      ? left.sortTimestampMs - right.sortTimestampMs
      : left.fileName.localeCompare(right.fileName),
  );

  const overflowCount = metas.length - maxEntries;
  for (let idx = 0; idx < overflowCount; idx += 1) {
    const victim = metas[idx];
    if (victim !== undefined) {
      await unlinkIgnoreMissing(victim.absolutePath);
    }
  }
}

async function readCacheEntry<TValue>(
  stateRoot: string,
  key: AnalysisSnapshotCacheKey,
  validate: ((raw: unknown) => raw is TValue) | undefined,
): Promise<TValue | null> {
  const repoDir = resolveRepoCacheDir(stateRoot, deriveCacheRepoHash(key.workspaceId));
  const filePath = path.join(repoDir, `${computeAnalysisCacheKeyHash(key)}${JSON_SUFFIX}`);

  let rawText: string;
  try {
    rawText = await fs.promises.readFile(filePath, "utf8");
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "ENOENT") return null;
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    await unlinkIgnoreMissing(filePath).catch(() => undefined);
    return null;
  }

  if (
    !isObjectRecord(parsed) ||
    parsed["schemaVersion"] !== ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION ||
    typeof parsed["savedAtMs"] !== "number" ||
    !matchesCacheKey(parsed["key"], key) ||
    !("value" in parsed)
  ) {
    await unlinkIgnoreMissing(filePath).catch(() => undefined);
    return null;
  }

  const value = parsed["value"];
  if (validate !== undefined && !validate(value)) {
    await unlinkIgnoreMissing(filePath).catch(() => undefined);
    return null;
  }

  return value as TValue;
}

async function writeCacheEntry<TValue>(
  stateRoot: string,
  maxEntries: number,
  nowMs: () => number,
  key: AnalysisSnapshotCacheKey,
  value: TValue,
): Promise<void> {
  const repoDir = resolveRepoCacheDir(stateRoot, deriveCacheRepoHash(key.workspaceId));
  await fs.promises.mkdir(repoDir, { recursive: true });
  const boundary = createWorkspaceBoundary(repoDir);
  if (!boundary.ok) {
    throw new Error(boundary.error.message);
  }

  const fileName = `${computeAnalysisCacheKeyHash(key)}${JSON_SUFFIX}`;
  const wpResult = createWorkspacePath(fileName);
  if (!wpResult.ok) {
    throw new Error(wpResult.error.message);
  }

  const envelope: StoredCacheEnvelope<TValue> = {
    schemaVersion: ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION,
    savedAtMs: nowMs(),
    key,
    value,
  };
  const writeResult = await writeFileAtomicallyInsideBoundaryAsync(
    boundary.value,
    wpResult.value,
    `${JSON.stringify(envelope)}\n`,
  );
  if (!writeResult.ok) {
    throw new Error(writeResult.error.message);
  }
  await evictOverflowCacheFiles(repoDir, maxEntries);
}

async function invalidateRepoCacheDir(stateRoot: string, workspaceId: string): Promise<number> {
  const repoDir = resolveRepoCacheDir(stateRoot, deriveCacheRepoHash(workspaceId));
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(repoDir, { withFileTypes: true });
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "ENOENT") return 0;
    throw error;
  }

  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(JSON_SUFFIX)) continue;
    await unlinkIgnoreMissing(path.join(repoDir, entry.name));
    removed += 1;
  }
  return removed;
}

export function createFileAnalysisSnapshotCache<TValue>(
  options: FileAnalysisSnapshotCacheOptions<TValue>,
): AnalysisSnapshotCache<TValue> {
  const maxEntries = options.maxEntries ?? DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("AnalysisSnapshotCache maxEntries must be a positive integer.");
  }
  const nowMs = options.nowMs ?? (() => Date.now());

  return {
    get: (key) => readCacheEntry(options.stateRoot, key, options.validate),
    set: (key, value) => writeCacheEntry(options.stateRoot, maxEntries, nowMs, key, value),
    invalidateRepo: (workspaceId) => invalidateRepoCacheDir(options.stateRoot, workspaceId),
  };
}

export function createInMemoryAnalysisSnapshotCache<TValue>(
  maxEntries: number = DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES,
): AnalysisSnapshotCache<TValue> {
  const boundedMax = Number.isInteger(maxEntries) && maxEntries >= 1
    ? maxEntries
    : DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES;
  const buckets = new Map<string, Map<string, TValue>>();

  return {
    async get(key: AnalysisSnapshotCacheKey): Promise<TValue | null> {
      const bucket = buckets.get(deriveCacheRepoHash(key.workspaceId));
      if (bucket === undefined) return null;
      const hash = computeAnalysisCacheKeyHash(key);
      return bucket.get(hash) ?? null;
    },

    async set(key: AnalysisSnapshotCacheKey, value: TValue): Promise<void> {
      const repoHash = deriveCacheRepoHash(key.workspaceId);
      let bucket = buckets.get(repoHash);
      if (bucket === undefined) {
        bucket = new Map();
        buckets.set(repoHash, bucket);
      }
      const hash = computeAnalysisCacheKeyHash(key);
      if (bucket.has(hash)) {
        bucket.delete(hash);
      } else if (bucket.size >= boundedMax) {
        const oldest = bucket.keys().next().value;
        if (oldest !== undefined) bucket.delete(oldest);
      }
      bucket.set(hash, value);
    },

    async invalidateRepo(workspaceId: string): Promise<number> {
      const repoHash = deriveCacheRepoHash(workspaceId);
      const bucket = buckets.get(repoHash);
      if (bucket === undefined) return 0;
      const count = bucket.size;
      buckets.delete(repoHash);
      return count;
    },
  };
}
