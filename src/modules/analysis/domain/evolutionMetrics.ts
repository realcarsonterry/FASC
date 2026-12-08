import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  CoChangePair,
  ComputeEvolutionMetricsOptions,
  EvolutionEvidenceReport,
  EvolutionFileChange,
  EvolutionHistoryInput,
  FileChurnMetrics,
} from "./architectureAssessmentTypes.js";

export type {
  CoChangePair,
  ComputeEvolutionMetricsOptions,
  EvolutionEvidenceReport,
  EvolutionFileChange,
  EvolutionHistoryInput,
  FileChurnMetrics,
} from "./architectureAssessmentTypes.js";

export const DEFAULT_MAX_FILES_PER_EVOLUTION_COMMIT = 50;
export const DEFAULT_MIN_CO_CHANGE_COUNT = 3;
export const DEFAULT_MIN_CO_CHANGE_RATIO = 0.5;

const MS_PER_DAY = 86_400_000;

const NON_CODE_ARTIFACT_EXTENSIONS = new Set([
  ".md",
  ".mdx",
  ".txt",
  ".rst",
  ".adoc",
  ".lock",
  ".sum",
]);

const NON_CODE_ARTIFACT_BASENAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "poetry.lock",
  "uv.lock",
  "cargo.lock",
  "composer.lock",
  "gemfile.lock",
  "go.sum",
  "license",
  "license.md",
  "license.txt",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
]);

export function isNonCodeArtifactFile(filePath: WorkspacePath): boolean {
  const slashIdx = filePath.lastIndexOf("/");
  const baseName = (slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath).toLowerCase();
  if (NON_CODE_ARTIFACT_BASENAMES.has(baseName)) return true;
  const dotIdx = baseName.lastIndexOf(".");
  if (dotIdx <= 0) return false;
  return NON_CODE_ARTIFACT_EXTENSIONS.has(baseName.slice(dotIdx));
}

interface CommitBucket {
  readonly committedAtIso: string;
  readonly committedAtMs: number;
  readonly files: Map<WorkspacePath, { added: number; deleted: number }>;
}

interface FileChurnAcc {
  commitCount: number;
  addedLines: number;
  deletedLines: number;
  lastChangedAt: string;
  lastChangedMs: number;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function parseTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractExtensionFamily(filePath: WorkspacePath): string {
  const slashIdx = filePath.lastIndexOf("/");
  const baseName = slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
  const dotIdx = baseName.lastIndexOf(".");
  if (dotIdx <= 0) return "";
  const ext = baseName.slice(dotIdx).toLowerCase();
  if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") return "ts";
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") return "js";
  if (ext === ".py" || ext === ".pyi") return "py";
  return ext.slice(1);
}

function extractDirectory(filePath: WorkspacePath): string {
  const slashIdx = filePath.lastIndexOf("/");
  return slashIdx >= 0 ? filePath.slice(0, slashIdx) : ".";
}

function groupByCommit(changes: readonly EvolutionFileChange[]): Map<string, CommitBucket> {
  const commits = new Map<string, CommitBucket>();
  for (const change of changes) {
    let bucket = commits.get(change.commitSha);
    if (bucket === undefined) {
      bucket = { committedAtIso: change.committedAtIso, committedAtMs: parseTimestampMs(change.committedAtIso), files: new Map() };
      commits.set(change.commitSha, bucket);
    }
    const existing = bucket.files.get(change.file);
    const added = Math.max(0, change.addedLines);
    const deleted = Math.max(0, change.deletedLines);
    if (existing !== undefined) {
      existing.added += added;
      existing.deleted += deleted;
    } else {
      bucket.files.set(change.file, { added, deleted });
    }
  }
  return commits;
}

function buildCoChangePairs(
  pairCounts: ReadonlyMap<string, number>,
  commitCountByFile: ReadonlyMap<WorkspacePath, number>,
  minCoChangeCount: number,
  minCoChangeRatio: number,
): readonly CoChangePair[] {
  const pairs: CoChangePair[] = [];
  for (const [key, coChangeCount] of pairCounts) {
    if (coChangeCount < minCoChangeCount) continue;
    const sepIdx = key.indexOf("\u0000");
    if (sepIdx <= 0) continue;
    const fileA = key.slice(0, sepIdx) as WorkspacePath;
    const fileB = key.slice(sepIdx + 1) as WorkspacePath;
    if (isNonCodeArtifactFile(fileA) || isNonCodeArtifactFile(fileB)) continue;
    const fileACommitCount = commitCountByFile.get(fileA) ?? 0;
    const fileBCommitCount = commitCountByFile.get(fileB) ?? 0;
    const denominator = Math.max(fileACommitCount, fileBCommitCount);
    if (denominator <= 0) continue;
    const couplingRatio = round2(coChangeCount / denominator);
    if (couplingRatio < minCoChangeRatio) continue;
    const extA = extractExtensionFamily(fileA);
    const extB = extractExtensionFamily(fileB);
    pairs.push({
      fileA, fileB, coChangeCount, fileACommitCount, fileBCommitCount, couplingRatio,
      isCrossLanguage: extA.length > 0 && extB.length > 0 && extA !== extB,
      isCrossDirectory: extractDirectory(fileA) !== extractDirectory(fileB),
    });
  }
  pairs.sort((l, r) => {
    if (r.coChangeCount !== l.coChangeCount) return r.coChangeCount - l.coChangeCount;
    if (r.couplingRatio !== l.couplingRatio) return r.couplingRatio - l.couplingRatio;
    const cmpA = compareWorkspacePaths(l.fileA, r.fileA);
    return cmpA !== 0 ? cmpA : compareWorkspacePaths(l.fileB, r.fileB);
  });
  return pairs;
}

function buildFileChurnList(
  churnByFile: ReadonlyMap<WorkspacePath, FileChurnAcc>,
  referenceTimeMs: number,
  windowDays: number,
): readonly FileChurnMetrics[] {
  const safeWindowDays = Math.max(1, windowDays);
  const results: FileChurnMetrics[] = [];
  for (const [file, acc] of churnByFile) {
    const ageDays = Math.max(0, (referenceTimeMs - acc.lastChangedMs) / MS_PER_DAY);
    const recencyScore = round2(Math.max(0, Math.min(1, 1 - ageDays / safeWindowDays)));
    const totalChurnLines = acc.addedLines + acc.deletedLines;
    const churnScore = round2(acc.commitCount * 10 + Math.log1p(totalChurnLines) * 2 + recencyScore * 5);
    results.push({
      file, commitCount: acc.commitCount, addedLines: acc.addedLines, deletedLines: acc.deletedLines,
      netLines: acc.addedLines - acc.deletedLines, totalChurnLines, lastChangedAt: acc.lastChangedAt,
      recencyScore, churnScore,
    });
  }
  results.sort((l, r) =>
    r.churnScore !== l.churnScore ? r.churnScore - l.churnScore : compareWorkspacePaths(l.file, r.file),
  );
  return results;
}

function accumulateCommitBucket(
  bucket: CommitBucket,
  churnByFile: Map<WorkspacePath, FileChurnAcc>,
  pairCounts: Map<string, number>,
): void {
  const sortedFiles = [...bucket.files.keys()].sort(compareWorkspacePaths);
  for (const file of sortedFiles) {
    const delta = bucket.files.get(file);
    if (delta === undefined) continue;
    const existing = churnByFile.get(file);
    if (existing !== undefined) {
      existing.commitCount += 1;
      existing.addedLines += delta.added;
      existing.deletedLines += delta.deleted;
      if (bucket.committedAtMs > existing.lastChangedMs) {
        existing.lastChangedMs = bucket.committedAtMs;
        existing.lastChangedAt = bucket.committedAtIso;
      }
    } else {
      churnByFile.set(file, {
        commitCount: 1, addedLines: delta.added, deletedLines: delta.deleted,
        lastChangedAt: bucket.committedAtIso, lastChangedMs: bucket.committedAtMs,
      });
    }
  }
  for (let i = 0; i < sortedFiles.length; i += 1) {
    const fileA = sortedFiles[i];
    if (fileA === undefined) continue;
    for (let j = i + 1; j < sortedFiles.length; j += 1) {
      const fileB = sortedFiles[j];
      if (fileB === undefined) continue;
      const key = `${fileA}\u0000${fileB}`;
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    }
  }
}

function buildDegradedEvolutionReport(input: EvolutionHistoryInput, truncated: boolean): EvolutionEvidenceReport {
  const reason = input.degradedReason ?? "GIT_HISTORY_UNAVAILABLE";
  const detail = input.degradedDetail !== undefined ? ` (${input.degradedDetail})` : "";
  return {
    available: false, degradedReason: reason, windowDays: input.windowDays,
    scannedCommitCount: input.scannedCommitCount, analyzedCommitCount: 0,
    skippedBulkCommitCount: input.skippedBulkCommitCount ?? 0, truncated,
    fileChurn: [], coChangePairs: [],
    limitations: [`Git evolution evidence unavailable [${reason}]${detail}; priority scoring fell back to static-only analysis.`],
  };
}

function buildEvolutionLimitations(truncated: boolean, skippedBulkCommitCount: number, maxFilesPerCommit: number): readonly string[] {
  const limitations: string[] = [];
  if (truncated) limitations.push("Git log output reached the max buffer cap and was truncated; trailing incomplete records were discarded.");
  if (skippedBulkCommitCount > 0) {
    limitations.push(`Skipped ${skippedBulkCommitCount} bulk commit(s) touching more than ${maxFilesPerCommit} files to avoid formatting/migration co-change noise.`);
  }
  return limitations;
}

export function computeEvolutionMetrics(
  input: EvolutionHistoryInput,
  options?: ComputeEvolutionMetricsOptions,
): EvolutionEvidenceReport {
  const maxFilesPerCommit = options?.maxFilesPerCommit ?? input.maxFilesPerCommit ?? DEFAULT_MAX_FILES_PER_EVOLUTION_COMMIT;
  const minCoChangeCount = options?.minCoChangeCount ?? DEFAULT_MIN_CO_CHANGE_COUNT;
  const minCoChangeRatio = options?.minCoChangeRatio ?? DEFAULT_MIN_CO_CHANGE_RATIO;
  const truncated = input.truncated === true;
  if (!input.available) return buildDegradedEvolutionReport(input, truncated);

  const commits = groupByCommit(input.changes);
  const churnByFile = new Map<WorkspacePath, FileChurnAcc>();
  const pairCounts = new Map<string, number>();
  let skippedBulkCommitCount = input.skippedBulkCommitCount ?? 0;
  let analyzedCommitCount = 0;
  let latestCommitMs = 0;

  for (const bucket of commits.values()) {
    if (bucket.files.size > maxFilesPerCommit) {
      skippedBulkCommitCount += 1;
      continue;
    }
    analyzedCommitCount += 1;
    latestCommitMs = Math.max(latestCommitMs, bucket.committedAtMs);
    accumulateCommitBucket(bucket, churnByFile, pairCounts);
  }

  const parsedRefMs = input.referenceTimeIso !== undefined ? parseTimestampMs(input.referenceTimeIso) : 0;
  const fileChurn = buildFileChurnList(churnByFile, parsedRefMs > 0 ? parsedRefMs : latestCommitMs, input.windowDays);
  const commitCountByFile = new Map<WorkspacePath, number>(fileChurn.map((f) => [f.file, f.commitCount]));
  const coChangePairs = buildCoChangePairs(pairCounts, commitCountByFile, minCoChangeCount, minCoChangeRatio);

  return {
    available: true, degradedReason: null, windowDays: input.windowDays,
    scannedCommitCount: Math.max(input.scannedCommitCount, commits.size),
    analyzedCommitCount, skippedBulkCommitCount, truncated, fileChurn, coChangePairs,
    limitations: buildEvolutionLimitations(truncated, skippedBulkCommitCount, maxFilesPerCommit),
  };
}
