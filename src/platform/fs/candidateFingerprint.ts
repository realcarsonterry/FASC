import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

const DEFAULT_EXCLUDED_DIR_NAMES: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".cache",
  "coverage",
  ".nyc_output",
]);

export interface WorktreeContentSnapshot {
  readonly fingerprint: string;
  readonly fileCount: number;
  readonly files: ReadonlyMap<string, string>;
}

export interface WorktreeContentDrift {
  readonly drifted: boolean;
  readonly modifiedFiles: readonly string[];
  readonly addedFiles: readonly string[];
  readonly deletedFiles: readonly string[];
}

export interface CandidateFingerprintError {
  readonly code: "CANDIDATE_FINGERPRINT_ERROR";
  readonly message: string;
}

function normalizeRelativeExcludePrefixes(
  excludeRelativeDirs: readonly string[] | undefined,
): readonly string[] {
  if (excludeRelativeDirs === undefined || excludeRelativeDirs.length === 0) {
    return [];
  }
  return excludeRelativeDirs
    .map((dir) => dir.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, ""))
    .filter((dir) => dir.length > 0 && dir !== ".");
}

function isExcludedRelativePath(
  relativePosix: string,
  excludedPrefixes: readonly string[],
): boolean {
  for (const prefix of excludedPrefixes) {
    if (relativePosix === prefix || relativePosix.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function hashFileBytes(absolutePath: string): string {
  const bytes = fs.readFileSync(absolutePath);
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function walkDirectory(params: {
  readonly rootAbs: string;
  readonly currentAbs: string;
  readonly currentRelPosix: string;
  readonly excludedPrefixes: readonly string[];
  readonly fileHashes: Map<string, string>;
}): void {
  const entries = fs.readdirSync(params.currentAbs, { withFileTypes: true });
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  for (const entry of entries) {
    if (DEFAULT_EXCLUDED_DIR_NAMES.has(entry.name) || entry.name.endsWith(".fasc-tmp")) {
      continue;
    }
    const relPosix =
      params.currentRelPosix.length > 0 ? `${params.currentRelPosix}/${entry.name}` : entry.name;
    if (isExcludedRelativePath(relPosix, params.excludedPrefixes)) {
      continue;
    }
    const absPath = path.join(params.currentAbs, entry.name);
    const stat = fs.lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      // Hash symlink target string deterministically without escaping boundary.
      const linkTarget = fs.readlinkSync(absPath);
      const linkHash = crypto
        .createHash("sha256")
        .update(`symlink:${linkTarget}`, "utf8")
        .digest("hex");
      params.fileHashes.set(relPosix, linkHash);
      continue;
    }
    if (stat.isDirectory()) {
      walkDirectory({
        rootAbs: params.rootAbs,
        currentAbs: absPath,
        currentRelPosix: relPosix,
        excludedPrefixes: params.excludedPrefixes,
        fileHashes: params.fileHashes,
      });
      continue;
    }
    if (stat.isFile()) {
      params.fileHashes.set(relPosix, hashFileBytes(absPath));
    }
  }
}

/**
 * Computes a deterministic SHA-256 content fingerprint of the candidate worktree,
 * including all tracked AND untracked candidate files (excluding VCS/dependency/runtime caches
 * and any explicitly declared build-output directories).
 */
export function captureWorktreeContentSnapshot(
  worktreeRootAbs: string,
  options?: { readonly excludeRelativeDirs?: readonly string[] },
): Result<WorktreeContentSnapshot, CandidateFingerprintError> {
  try {
    const fileHashes = new Map<string, string>();
    walkDirectory({
      rootAbs: worktreeRootAbs,
      currentAbs: worktreeRootAbs,
      currentRelPosix: "",
      excludedPrefixes: normalizeRelativeExcludePrefixes(options?.excludeRelativeDirs),
      fileHashes,
    });
    const sortedEntries = [...fileHashes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const aggregateHash = crypto.createHash("sha256");
    for (const [relPath, fileHash] of sortedEntries) {
      aggregateHash.update(`${relPath}\0${fileHash}\n`, "utf8");
    }
    return ok({
      fingerprint: aggregateHash.digest("hex"),
      fileCount: sortedEntries.length,
      files: fileHashes,
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to compute candidate worktree fingerprint.";
    return err({ code: "CANDIDATE_FINGERPRINT_ERROR", message });
  }
}

export function compareWorktreeContentSnapshots(
  before: WorktreeContentSnapshot,
  after: WorktreeContentSnapshot,
): WorktreeContentDrift {
  const modifiedFiles: string[] = [];
  const addedFiles: string[] = [];
  const deletedFiles: string[] = [];

  for (const [filePath, beforeHash] of before.files.entries()) {
    const afterHash = after.files.get(filePath);
    if (afterHash === undefined) {
      deletedFiles.push(filePath);
    } else if (afterHash !== beforeHash) {
      modifiedFiles.push(filePath);
    }
  }
  for (const filePath of after.files.keys()) {
    if (!before.files.has(filePath)) {
      addedFiles.push(filePath);
    }
  }

  modifiedFiles.sort();
  addedFiles.sort();
  deletedFiles.sort();
  return {
    drifted: modifiedFiles.length > 0 || addedFiles.length > 0 || deletedFiles.length > 0,
    modifiedFiles,
    addedFiles,
    deletedFiles,
  };
}
