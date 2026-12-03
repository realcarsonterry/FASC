import fs from "node:fs";
import path from "node:path";
import { getFsErrorCode } from "../fs/retryFs.js";

const EPOCH_PAD_WIDTH = 15;
const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const JSON_SUFFIX = ".json";

export class CorruptStorageRecordError extends Error {
  readonly code = "CORRUPT_EVIDENCE_FILE" as const;
  readonly fileName: string;

  constructor(fileName: string, message: string) {
    super(message);
    this.name = "CorruptStorageRecordError";
    this.fileName = fileName;
  }
}

export interface StoredFileRef {
  readonly fileName: string;
  readonly absolutePath: string;
  readonly recordId: string;
}

export function isSafeRecordFileSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment.length <= 128 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("..") &&
    SAFE_SEGMENT_PATTERN.test(segment)
  );
}

export function buildRecordFileName(epochMs: number, recordId: string): string {
  const clamped = Number.isFinite(epochMs) && epochMs >= 0 ? Math.floor(epochMs) : Date.now();
  return `${String(clamped).padStart(EPOCH_PAD_WIDTH, "0")}_${recordId}${JSON_SUFFIX}`;
}

export function parseRecordIdFromFileName(fileName: string): string | null {
  if (!fileName.endsWith(JSON_SUFFIX)) {
    return null;
  }
  const stem = fileName.slice(0, -JSON_SUFFIX.length);
  const sepIndex = stem.indexOf("_");
  if (sepIndex < 1 || sepIndex === stem.length - 1) {
    return null;
  }
  const prefix = stem.slice(0, sepIndex);
  return /^\d+$/.test(prefix) ? stem.slice(sepIndex + 1) : null;
}

export async function listJsonFilesInDir(dirPath: string): Promise<readonly StoredFileRef[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "ENOENT") {
      return [];
    }
    throw error;
  }

  const refs: StoredFileRef[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(JSON_SUFFIX) || entry.name.startsWith(".")) {
      continue;
    }
    const parsedId = parseRecordIdFromFileName(entry.name);
    if (parsedId === null) {
      throw new CorruptStorageRecordError(
        entry.name,
        `Evidence storage directory contains unrecognized JSON file '${entry.name}'.`,
      );
    }
    refs.push({ fileName: entry.name, absolutePath: path.join(dirPath, entry.name), recordId: parsedId });
  }
  return refs;
}

export async function readAndValidateRecord<TRecord>(
  ref: StoredFileRef,
  validate: (raw: unknown) => raw is TRecord,
): Promise<TRecord | null> {
  let content: string;
  try {
    content = await fs.promises.readFile(ref.absolutePath, "utf8");
  } catch (error: unknown) {
    if (getFsErrorCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new CorruptStorageRecordError(
      ref.fileName,
      `Corrupt JSON in stored evidence file '${ref.fileName}'.`,
    );
  }
  if (!validate(parsed)) {
    throw new CorruptStorageRecordError(
      ref.fileName,
      `Stored evidence file '${ref.fileName}' failed schema validation.`,
    );
  }
  return parsed;
}
