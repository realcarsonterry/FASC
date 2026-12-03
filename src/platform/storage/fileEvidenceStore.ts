import fs from "node:fs";
import path from "node:path";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import { writeFileAtomicallyInsideBoundaryAsync } from "../fs/atomicWrite.js";
import { getFsErrorCode, retryFsAsync } from "../fs/retryFs.js";
import { createWorkspaceBoundary } from "../fs/workspaceBoundary.js";
import {
  buildRecordFileName,
  isSafeRecordFileSegment,
  listJsonFilesInDir,
  readAndValidateRecord,
} from "./recordFileCodec.js";
import type { StoredFileRef } from "./recordFileCodec.js";
import { resolveEvidenceRootDir, resolveRepoEvidenceDir } from "./stateDirectory.js";

export { CorruptStorageRecordError, isSafeRecordFileSegment } from "./recordFileCodec.js";
export const DEFAULT_FILE_EVIDENCE_MAX_ENTRIES = 200;

export interface FileAtomicRecordPage<TSummary> {
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly items: readonly TSummary[];
}

export interface FileAtomicRecordListInput {
  readonly offset?: number;
  readonly limit?: number;
  readonly bucketKey?: string;
}

export interface FileAtomicRecordStore<TRecord, TSummary> {
  save(record: TRecord): Promise<void>;
  getById(recordId: string, bucketKey?: string): Promise<TRecord | null>;
  listSummary(input?: FileAtomicRecordListInput): Promise<FileAtomicRecordPage<TSummary>>;
}

export interface FileAtomicRecordStoreOptions<TRecord, TSummary> {
  readonly stateRoot: string;
  readonly maxEntries?: number;
  readonly defaultLimit?: number;
  readonly maxLimit?: number;
  getRecordId(record: TRecord): string;
  getBucketKey(record: TRecord): string;
  getCreatedAtMs(record: TRecord): number;
  sanitize(record: TRecord): TRecord;
  validate(raw: unknown): raw is TRecord;
  toSummary(record: TRecord): TSummary;
}

async function listBucketDirs(evidenceRoot: string, bucketKey?: string): Promise<readonly string[]> {
  if (bucketKey !== undefined) {
    if (!isSafeRecordFileSegment(bucketKey)) {
      throw new RangeError("Invalid evidence storage bucket key.");
    }
    return [path.join(evidenceRoot, bucketKey)];
  }
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(evidenceRoot, { withFileTypes: true });
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "ENOENT") {
      return [];
    }
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && isSafeRecordFileSegment(entry.name))
    .map((entry) => path.join(evidenceRoot, entry.name))
    .sort();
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

async function evictOverflowFiles(bucketDir: string, maxEntries: number): Promise<void> {
  const files = await listJsonFilesInDir(bucketDir);
  if (files.length <= maxEntries) {
    return;
  }
  const oldestFirst = [...files].sort((a, b) => a.fileName.localeCompare(b.fileName));
  const overflowCount = oldestFirst.length - maxEntries;
  for (let i = 0; i < overflowCount; i += 1) {
    const target = oldestFirst[i];
    if (target !== undefined) {
      await unlinkIgnoreMissing(target.absolutePath);
    }
  }
}

function normalizeBounds(
  input: FileAtomicRecordListInput | undefined,
  defaultLimit: number,
  maxLimit: number,
): { readonly offset: number; readonly limit: number } {
  const rawOffset = input?.offset ?? 0;
  const rawLimit = input?.limit ?? defaultLimit;
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, maxLimit) : defaultLimit;
  return { offset, limit };
}

async function saveRecordAtomically<TRecord, TSummary>(
  options: FileAtomicRecordStoreOptions<TRecord, TSummary>,
  maxEntries: number,
  record: TRecord,
): Promise<void> {
  const sanitized = options.sanitize(record);
  const recordId = options.getRecordId(sanitized);
  const bucketKey = options.getBucketKey(sanitized);
  if (!isSafeRecordFileSegment(recordId)) {
    throw new RangeError(`Unsafe evidence record ID '${recordId}'.`);
  }
  if (!isSafeRecordFileSegment(bucketKey)) {
    throw new RangeError(`Unsafe evidence storage bucket key '${bucketKey}'.`);
  }

  const bucketDir = resolveRepoEvidenceDir(options.stateRoot, bucketKey);
  await fs.promises.mkdir(bucketDir, { recursive: true });
  const boundary = createWorkspaceBoundary(bucketDir);
  if (!boundary.ok) {
    throw new Error(boundary.error.message);
  }

  const wpResult = createWorkspacePath(buildRecordFileName(options.getCreatedAtMs(sanitized), recordId));
  if (!wpResult.ok) {
    throw new Error(wpResult.error.message);
  }

  const writeRes = await writeFileAtomicallyInsideBoundaryAsync(
    boundary.value,
    wpResult.value,
    `${JSON.stringify(sanitized, null, 2)}\n`,
  );
  if (!writeRes.ok) {
    throw new Error(writeRes.error.message);
  }
  await evictOverflowFiles(bucketDir, maxEntries);
}

async function collectAllRefs(
  evidenceRoot: string,
  bucketKey?: string,
): Promise<readonly StoredFileRef[]> {
  const bucketDirs = await listBucketDirs(evidenceRoot, bucketKey);
  const allRefs: StoredFileRef[] = [];
  for (const dir of bucketDirs) {
    allRefs.push(...(await listJsonFilesInDir(dir)));
  }
  return allRefs;
}

export function createFileAtomicRecordStore<TRecord, TSummary>(
  options: FileAtomicRecordStoreOptions<TRecord, TSummary>,
): FileAtomicRecordStore<TRecord, TSummary> {
  const maxEntries = options.maxEntries ?? DEFAULT_FILE_EVIDENCE_MAX_ENTRIES;
  const defaultLimit = options.defaultLimit ?? 20;
  const maxLimit = options.maxLimit ?? 100;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("FileAtomicRecordStore maxEntries must be a positive integer.");
  }
  const evidenceRoot = resolveEvidenceRootDir(options.stateRoot);

  return {
    save: (record) => saveRecordAtomically(options, maxEntries, record),

    async getById(recordId: string, bucketKey?: string): Promise<TRecord | null> {
      if (!isSafeRecordFileSegment(recordId)) {
        return null;
      }
      const allRefs = await collectAllRefs(evidenceRoot, bucketKey);
      const matching = allRefs
        .filter((ref) => ref.recordId === recordId)
        .sort((a, b) => b.fileName.localeCompare(a.fileName));
      return matching[0] !== undefined ? readAndValidateRecord(matching[0], options.validate) : null;
    },

    async listSummary(input?: FileAtomicRecordListInput): Promise<FileAtomicRecordPage<TSummary>> {
      const { offset, limit } = normalizeBounds(input, defaultLimit, maxLimit);
      const allRefs = await collectAllRefs(evidenceRoot, input?.bucketKey);
      const newestFirst = [...allRefs].sort((a, b) => b.fileName.localeCompare(a.fileName));
      const pageRefs = newestFirst.slice(offset, offset + limit);

      const items: TSummary[] = [];
      for (const ref of pageRefs) {
        const record = await readAndValidateRecord(ref, options.validate);
        if (record !== null) {
          items.push(options.toSummary(record));
        }
      }
      return { total: newestFirst.length, offset, limit, items };
    },
  };
}
