import type { UnifiedResidualUnknown } from "../../../languages/contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ResidualUnknown,
  SourcePosition,
  UnknownAggregateGroup,
  UnknownCategory,
  UnknownScanReport,
  UnknownSeverity,
  UnknownsProjectionOptions,
} from "./types.js";

export interface RawUnknownFinding {
  readonly category: UnknownCategory;
  readonly rawCategory?: string;
  readonly severity: UnknownSeverity;
  readonly file: WorkspacePath;
  readonly position: SourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}

export const ANALYSIS_LIMITATIONS: readonly string[] = [
  "Static AST analysis does not execute target code and cannot guarantee detection of all runtime dynamic behaviors (such as reflection, dynamic evaluation, or runtime monkey-patching).",
  "Only source files resolved within the workspace boundary and active project scope are analyzed; excluded or generated directories are omitted.",
  "Hotspot scores are deterministic heuristic rankings derived from raw metrics (effectiveLines, fanIn, fanOut, inCycle) and should be interpreted alongside the raw metrics.",
];

const SEVERITY_ORDER: Readonly<Record<UnknownSeverity, number>> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

const PRESERVED_RAW_CATEGORIES = new Set<UnknownCategory>([
  "eval_call",
  "new_function",
  "explicit_any",
]);

function resolveEffectiveCategory(finding: UnifiedResidualUnknown | RawUnknownFinding): UnknownCategory {
  if (
    finding.rawCategory !== undefined &&
    PRESERVED_RAW_CATEGORIES.has(finding.rawCategory as UnknownCategory)
  ) {
    return finding.rawCategory as UnknownCategory;
  }
  return finding.category;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareFindings(left: RawUnknownFinding, right: RawUnknownFinding): number {
  const fileCmp = compareWorkspacePaths(left.file, right.file);
  if (fileCmp !== 0) return fileCmp;
  if (left.position.line !== right.position.line) return left.position.line - right.position.line;
  if (left.position.column !== right.position.column) {
    return left.position.column - right.position.column;
  }
  const catCmp = compareStrings(left.category, right.category);
  if (catCmp !== 0) return catCmp;
  const sevCmp = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
  if (sevCmp !== 0) return sevCmp;
  return compareStrings(left.reason, right.reason);
}

function compareBySeverityPriority(left: ResidualUnknown, right: ResidualUnknown): number {
  const sevCmp = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
  if (sevCmp !== 0) return sevCmp;
  return compareFindings(left, right);
}

function deriveDirectoryOfFile(filePath: WorkspacePath): string {
  const slashIdx = filePath.lastIndexOf("/");
  return slashIdx > 0 ? filePath.slice(0, slashIdx) : ".";
}

export function normalizeUnifiedUnknown(finding: UnifiedResidualUnknown): ResidualUnknown {
  const effectiveCategory = resolveEffectiveCategory(finding);
  return {
    id: finding.id,
    category: effectiveCategory,
    ...(finding.rawCategory !== undefined ? { rawCategory: finding.rawCategory } : {}),
    severity: finding.severity,
    file: finding.file,
    position: finding.position,
    reason: finding.reason,
    impact: finding.impact,
    suggestedAction: finding.suggestedAction,
  };
}

export function buildUnknownScanReport(
  findings: readonly (RawUnknownFinding | UnifiedResidualUnknown)[],
  limitations: readonly string[] = ANALYSIS_LIMITATIONS,
): UnknownScanReport {
  const normalized: RawUnknownFinding[] = findings.map((item) => ({
    category: resolveEffectiveCategory(item),
    ...(item.rawCategory !== undefined ? { rawCategory: item.rawCategory } : {}),
    severity: item.severity,
    file: item.file,
    position: item.position,
    reason: item.reason,
    impact: item.impact,
    suggestedAction: item.suggestedAction,
  }));

  const sorted = [...normalized].sort(compareFindings);
  const keyCounts = new Map<string, number>();

  const bySeverity: Record<UnknownSeverity, number> = {
    blocking: 0,
    warning: 0,
    info: 0,
  };
  const byCategory: Record<UnknownCategory, number> = {
    dynamic_import: 0,
    dynamic_execution: 0,
    metaprogramming: 0,
    unresolved_import: 0,
    type_bypass: 0,
    unsupported_syntax: 0,
    cross_language_boundary: 0,
    eval_call: 0,
    new_function: 0,
    explicit_any: 0,
  };

  const items: ResidualUnknown[] = sorted.map((finding) => {
    const baseKey = `${finding.category}:${finding.file}:${finding.position.line}:${finding.position.column}`;
    const occurrence = (keyCounts.get(baseKey) ?? 0) + 1;
    keyCounts.set(baseKey, occurrence);
    const id = occurrence === 1 ? baseKey : `${baseKey}#${occurrence}`;

    bySeverity[finding.severity] += 1;
    byCategory[finding.category] += 1;

    return {
      id,
      category: finding.category,
      ...(finding.rawCategory !== undefined ? { rawCategory: finding.rawCategory } : {}),
      severity: finding.severity,
      file: finding.file,
      position: finding.position,
      reason: finding.reason,
      impact: finding.impact,
      suggestedAction: finding.suggestedAction,
    };
  });

  return {
    summary: {
      total: items.length,
      bySeverity,
      byCategory,
    },
    items,
    limitations: limitations.length > 0 ? limitations : ANALYSIS_LIMITATIONS,
  };
}

export function summarizeUnknownsByCategoryAndDirectory(
  items: readonly ResidualUnknown[],
): {
  readonly byDirectory: Readonly<Record<string, number>>;
  readonly groups: readonly UnknownAggregateGroup[];
} {
  const dirCounts = new Map<string, number>();
  const groupAcc = new Map<
    string,
    {
      readonly category: UnknownCategory;
      readonly directory: string;
      readonly severity: UnknownSeverity;
      count: number;
      readonly sampleIds: string[];
    }
  >();

  for (const item of items) {
    const directory = deriveDirectoryOfFile(item.file);
    dirCounts.set(directory, (dirCounts.get(directory) ?? 0) + 1);
    const key = `${item.severity}\0${item.category}\0${directory}`;
    const existing = groupAcc.get(key);
    if (existing !== undefined) {
      existing.count += 1;
      if (existing.sampleIds.length < 3) existing.sampleIds.push(item.id);
    } else {
      groupAcc.set(key, {
        category: item.category,
        directory,
        severity: item.severity,
        count: 1,
        sampleIds: [item.id],
      });
    }
  }

  const byDirectory: Record<string, number> = {};
  for (const dir of [...dirCounts.keys()].sort(compareStrings)) {
    byDirectory[dir] = dirCounts.get(dir) ?? 0;
  }

  const groups: UnknownAggregateGroup[] = [...groupAcc.values()].sort(
    (left, right) =>
      SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
      right.count - left.count ||
      compareStrings(left.directory, right.directory) ||
      compareStrings(left.category, right.category),
  );

  return { byDirectory, groups };
}

/**
 * Output-only projection for unknown display filtering/truncation.
 * Approval, deletion risk profiling, and fitness gates MUST always read the
 * full un-truncated UnknownScanReport.
 */
export function projectUnknownScanReport(
  fullReport: UnknownScanReport,
  options?: UnknownsProjectionOptions,
): UnknownScanReport {
  if (
    options === undefined ||
    (options.unknownsLimit === undefined && options.onlyBlocking !== true)
  ) {
    return fullReport;
  }

  const matched =
    options.onlyBlocking === true
      ? fullReport.items.filter((item) => item.severity === "blocking")
      : [...fullReport.items];
  const prioritized = [...matched].sort(compareBySeverityPriority);
  const returned =
    options.unknownsLimit !== undefined
      ? prioritized.slice(0, Math.max(0, options.unknownsLimit))
      : prioritized;
  const { byDirectory, groups } = summarizeUnknownsByCategoryAndDirectory(matched);

  return {
    summary: {
      ...fullReport.summary,
      totalCount: fullReport.items.length,
      matchedCount: matched.length,
      returnedCount: returned.length,
      truncatedCount: Math.max(0, matched.length - returned.length),
      byDirectory,
      groups,
    },
    items: returned,
    limitations: fullReport.limitations,
  };
}
