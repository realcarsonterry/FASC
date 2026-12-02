import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ResidualUnknown,
  SourcePosition,
  UnknownCategory,
  UnknownScanReport,
  UnknownSeverity,
} from "./types.js";

export interface RawUnknownFinding {
  readonly category: UnknownCategory;
  readonly severity: UnknownSeverity;
  readonly file: WorkspacePath;
  readonly position: SourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}

export const ANALYSIS_LIMITATIONS: readonly string[] = [
  "Static TypeScript AST analysis does not execute target code and cannot guarantee detection of all runtime dynamic behaviors (such as Proxy traps, reflection, aliased eval/Function references, or runtime monkey-patching).",
  "Only TypeScript files resolved within the workspace boundary and tsconfig scope are analyzed; files excluded by tsconfig or located in node_modules/dist/build/coverage are omitted.",
  "Hotspot scores are deterministic heuristic rankings derived from raw metrics (effectiveLines, fanIn, fanOut, inCycle) and should be interpreted alongside the raw metrics.",
];

const SEVERITY_ORDER: Readonly<Record<UnknownSeverity, number>> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function compareFindings(left: RawUnknownFinding, right: RawUnknownFinding): number {
  const fileCmp = compareWorkspacePaths(left.file, right.file);
  if (fileCmp !== 0) {
    return fileCmp;
  }
  if (left.position.line !== right.position.line) {
    return left.position.line - right.position.line;
  }
  if (left.position.column !== right.position.column) {
    return left.position.column - right.position.column;
  }
  const catCmp = compareStrings(left.category, right.category);
  if (catCmp !== 0) {
    return catCmp;
  }
  const sevCmp = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
  if (sevCmp !== 0) {
    return sevCmp;
  }
  return compareStrings(left.reason, right.reason);
}

export function buildUnknownScanReport(
  findings: readonly RawUnknownFinding[],
): UnknownScanReport {
  const sorted = [...findings].sort(compareFindings);
  const keyCounts = new Map<string, number>();

  const bySeverity: Record<UnknownSeverity, number> = {
    blocking: 0,
    warning: 0,
    info: 0,
  };
  const byCategory: Record<UnknownCategory, number> = {
    dynamic_import: 0,
    eval_call: 0,
    new_function: 0,
    unresolved_import: 0,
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
    limitations: ANALYSIS_LIMITATIONS,
  };
}
