import fs from "node:fs";
import path from "node:path";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { execGitRaw } from "./gitCommandRunner.js";
import { resolveRepoRootImpl } from "./gitReadOps.js";
import type {
  GitCommitFileChange,
  GitCommitHistoryOptions,
  GitCommitHistorySummary,
  GitEvolutionDegradedReason,
  ResolvedGitClientOptions,
} from "./types.js";

export const DEFAULT_EVOLUTION_SINCE_DAYS = 90;
export const MIN_EVOLUTION_SINCE_DAYS = 1;
export const MAX_EVOLUTION_SINCE_DAYS = 3650;
export const DEFAULT_EVOLUTION_MAX_COMMITS = 500;
export const HARD_MAX_EVOLUTION_COMMITS = 500;
export const DEFAULT_MAX_FILES_PER_COMMIT = 50;

const COMMIT_MARKER = "__FASC_COMMIT__\u001f";
const MS_PER_DAY = 86_400_000;

interface ParsedCommitBlock {
  readonly commitSha: string;
  readonly committedAtIso: string;
  totalFileCount: number;
  readonly changes: GitCommitFileChange[];
}

interface BoundedQueryParams {
  readonly windowDays: number;
  readonly maxCommits: number;
  readonly maxFilesPerCommit: number;
  readonly now: Date;
  readonly signal?: AbortSignal;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function resolveQueryParams(options: GitCommitHistoryOptions | undefined): BoundedQueryParams {
  return {
    windowDays: clampInt(options?.sinceDays, DEFAULT_EVOLUTION_SINCE_DAYS, MIN_EVOLUTION_SINCE_DAYS, MAX_EVOLUTION_SINCE_DAYS),
    maxCommits: clampInt(options?.maxCommits, DEFAULT_EVOLUTION_MAX_COMMITS, 1, HARD_MAX_EVOLUTION_COMMITS),
    maxFilesPerCommit: clampInt(options?.maxFilesPerCommit, DEFAULT_MAX_FILES_PER_COMMIT, 1, 10_000),
    now: options?.now ?? new Date(),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  };
}

function makeDegradedSummary(
  reason: GitEvolutionDegradedReason,
  params: BoundedQueryParams,
  detail?: string,
): GitCommitHistorySummary {
  return {
    available: false,
    degradedReason: reason,
    ...(detail !== undefined ? { degradedDetail: detail } : {}),
    windowDays: params.windowDays,
    maxCommits: params.maxCommits,
    maxFilesPerCommit: params.maxFilesPerCommit,
    scannedCommitCount: 0,
    skippedBulkCommitCount: 0,
    truncated: false,
    changes: [],
  };
}

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function computeWorkspaceSubPrefix(topLevelDir: string, repoRoot: string): string {
  const rel = path.relative(safeRealpath(topLevelDir), safeRealpath(repoRoot)).replaceAll("\\", "/");
  if (rel.length === 0 || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) return "";
  return rel.replace(/\/+$/, "");
}

function normalizeGitFilePath(rawPath: string, subPrefix: string): WorkspacePath | null {
  const normalized = rawPath.trim().replaceAll("\\", "/");
  if (normalized.length === 0) return null;
  let candidate = normalized;
  if (subPrefix.length > 0) {
    const prefix = `${subPrefix}/`;
    if (!normalized.startsWith(prefix)) return null;
    candidate = normalized.slice(prefix.length);
  }
  const parsed = createWorkspacePath(candidate);
  return parsed.ok ? parsed.value : null;
}

function parseNumstatCount(rawToken: string): { readonly count: number; readonly isBinary: boolean } | null {
  if (rawToken === "-") return { count: 0, isBinary: true };
  if (!/^\d+$/.test(rawToken)) return null;
  const parsed = Number.parseInt(rawToken, 10);
  return Number.isSafeInteger(parsed) ? { count: parsed, isBinary: false } : null;
}

function parseNumstatLine(
  line: string,
  commitSha: string,
  committedAtIso: string,
  subPrefix: string,
): { readonly matched: boolean; readonly change: GitCommitFileChange | null } {
  const firstTab = line.indexOf("\t");
  const secondTab = firstTab > 0 ? line.indexOf("\t", firstTab + 1) : -1;
  if (firstTab <= 0 || secondTab <= firstTab + 1) return { matched: false, change: null };
  const added = parseNumstatCount(line.slice(0, firstTab));
  const deleted = parseNumstatCount(line.slice(firstTab + 1, secondTab));
  if (added === null || deleted === null) return { matched: false, change: null };
  const file = normalizeGitFilePath(line.slice(secondTab + 1), subPrefix);
  if (file === null) return { matched: true, change: null };
  return {
    matched: true,
    change: {
      commitSha, committedAtIso, file,
      addedLines: added.count, deletedLines: deleted.count,
      isBinary: added.isBinary || deleted.isBinary,
    },
  };
}

function parseCommitHeader(line: string): ParsedCommitBlock | null {
  const [rawSha = "", rawIso = ""] = line.slice(COMMIT_MARKER.length).split("\u001f");
  const commitSha = rawSha.trim();
  const committedAtIso = rawIso.trim();
  if (commitSha.length === 0 || committedAtIso.length === 0) return null;
  return { commitSha, committedAtIso, totalFileCount: 0, changes: [] };
}

export function parseGitNumstatOutput(
  stdout: string,
  stdoutTruncated: boolean,
  maxFilesPerCommit: number,
  subPrefix: string,
): { readonly scannedCommitCount: number; readonly skippedBulkCommitCount: number; readonly changes: readonly GitCommitFileChange[] } {
  let normalized = stdout.replaceAll("\r\n", "\n");
  if (stdoutTruncated) {
    const lastNewline = normalized.lastIndexOf("\n");
    normalized = lastNewline >= 0 ? normalized.slice(0, lastNewline) : "";
  }
  const blocks: ParsedCommitBlock[] = [];
  let current: ParsedCommitBlock | null = null;
  for (const line of normalized.split("\n")) {
    if (line.startsWith(COMMIT_MARKER)) {
      current = parseCommitHeader(line);
      if (current !== null) blocks.push(current);
      continue;
    }
    if (current === null || line.length === 0) continue;
    const parsed = parseNumstatLine(line, current.commitSha, current.committedAtIso, subPrefix);
    if (!parsed.matched) continue;
    current.totalFileCount += 1;
    if (parsed.change !== null) current.changes.push(parsed.change);
  }
  let skippedBulkCommitCount = 0;
  const changes: GitCommitFileChange[] = [];
  for (const block of blocks) {
    if (block.totalFileCount > maxFilesPerCommit) skippedBulkCommitCount += 1;
    else changes.push(...block.changes);
  }
  return { scannedCommitCount: blocks.length, skippedBulkCommitCount, changes };
}

function isUnbornOrEmptyHistoryError(stderr: string, stdout: string): boolean {
  const lower = `${stderr}\n${stdout}`.toLowerCase();
  return lower.includes("does not have any commits yet") || lower.includes("bad default revision") || lower.includes("unknown revision");
}

async function fetchNumstatLog(
  repoRoot: string,
  params: BoundedQueryParams,
  clientOptions: ResolvedGitClientOptions,
): Promise<{ readonly summary?: GitCommitHistorySummary; readonly stdout?: string; readonly truncated?: boolean }> {
  const sinceIso = new Date(params.now.getTime() - params.windowDays * MS_PER_DAY).toISOString();
  const logArgs = ["log", "--no-merges", "--no-renames", "--numstat", `--format=${COMMIT_MARKER}%H%x1f%cI`, "-n", String(params.maxCommits), `--since=${sinceIso}`];
  const execOpts = { readOnly: true, ...(params.signal !== undefined ? { signal: params.signal } : {}) };
  const logRaw = await execGitRaw(repoRoot, logArgs, clientOptions, execOpts);
  if (!logRaw.ok) {
    const reason: GitEvolutionDegradedReason = logRaw.error.code === "GIT_UNAVAILABLE" ? "GIT_UNAVAILABLE" : "GIT_HISTORY_UNAVAILABLE";
    return { summary: makeDegradedSummary(reason, params, logRaw.error.message) };
  }
  const output = logRaw.value;
  if (output.timedOut || output.aborted) {
    return { summary: makeDegradedSummary("GIT_HISTORY_UNAVAILABLE", params, output.timedOut ? "Git log query timed out." : "Git log query was aborted.") };
  }
  if (output.exitCode !== 0) {
    return { summary: makeDegradedSummary(isUnbornOrEmptyHistoryError(output.stderr, output.stdout) ? "NO_COMMIT_HISTORY" : "GIT_HISTORY_UNAVAILABLE", params) };
  }
  return { stdout: output.stdout, truncated: output.stdoutTruncated };
}

export async function readCommitHistorySummaryImpl(
  repoRoot: string,
  historyOptions: GitCommitHistoryOptions | undefined,
  clientOptions: ResolvedGitClientOptions,
): Promise<GitCommitHistorySummary> {
  const params = resolveQueryParams(historyOptions);
  const rootResult = await resolveRepoRootImpl(repoRoot, clientOptions, params.signal);
  if (!rootResult.ok) {
    const reason: GitEvolutionDegradedReason =
      rootResult.error.code === "GIT_UNAVAILABLE" || rootResult.error.code === "NOT_A_GIT_REPOSITORY"
        ? rootResult.error.code
        : "GIT_HISTORY_UNAVAILABLE";
    return makeDegradedSummary(reason, params, rootResult.error.message);
  }
  const execOpts = { readOnly: true, ...(params.signal !== undefined ? { signal: params.signal } : {}) };
  const shallowRaw = await execGitRaw(repoRoot, ["rev-parse", "--is-shallow-repository"], clientOptions, execOpts);
  if (shallowRaw.ok && shallowRaw.value.exitCode === 0 && shallowRaw.value.stdout.trim() === "true") {
    return makeDegradedSummary("SHALLOW_REPOSITORY", params, "Repository is a shallow Git clone; commit history is incomplete.");
  }
  const fetched = await fetchNumstatLog(repoRoot, params, clientOptions);
  if (fetched.summary !== undefined) return fetched.summary;
  const subPrefix = computeWorkspaceSubPrefix(rootResult.value.topLevelDir, repoRoot);
  const parsed = parseGitNumstatOutput(fetched.stdout ?? "", fetched.truncated === true, params.maxFilesPerCommit, subPrefix);
  if (parsed.scannedCommitCount === 0) {
    return makeDegradedSummary("NO_COMMIT_HISTORY", params, `No non-merge commits found within the last ${params.windowDays} day(s).`);
  }
  return {
    available: true, degradedReason: null,
    windowDays: params.windowDays, maxCommits: params.maxCommits, maxFilesPerCommit: params.maxFilesPerCommit,
    scannedCommitCount: parsed.scannedCommitCount, skippedBulkCommitCount: parsed.skippedBulkCommitCount,
    truncated: fetched.truncated === true, changes: parsed.changes,
  };
}
