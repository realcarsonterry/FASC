import type {
  ExternalCheckCategory,
  ExternalDiagnosticItem,
  ExternalDiagnosticRunResult,
} from "../../../languages/contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type {
  ExternalCheckCategorySummary,
  ExternalCheckDiffResult,
  ExternalCheckSkippedToolNotice,
  ExternalCheckToolStatus,
  ExternalCheckToolSummary,
  ExternalChecksGatePolicy,
} from "./externalChecksTypes.js";

function normalizeDiagnosticText(raw: string): string {
  return raw
    .replace(/\b(?:line|lines|col|column)\s*\d+(?:\s*[:,-]\s*\d+)?/gi, "")
    .replace(/:\d+(?::\d+)?\b/g, "")
    .replace(/\b\d+(?:\.\d+)?\b/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function buildExternalDiagnosticKey(item: ExternalDiagnosticItem): string {
  const seed =
    item.fingerprintSeed !== undefined && item.fingerprintSeed.trim().length > 0
      ? item.fingerprintSeed
      : item.message;
  const normalized = normalizeDiagnosticText(seed);
  return `${item.file}\0${item.category}\0${item.tool}\0${item.ruleId}\0${normalized}`;
}

function compareExternalDiagnostics(
  a: ExternalDiagnosticItem,
  b: ExternalDiagnosticItem,
): number {
  const fileCmp = compareWorkspacePaths(a.file, b.file);
  if (fileCmp !== 0) return fileCmp;
  if (a.line !== b.line) return a.line - b.line;
  const colA = a.column ?? 0;
  const colB = b.column ?? 0;
  if (colA !== colB) return colA - colB;
  if (a.tool !== b.tool) return a.tool < b.tool ? -1 : 1;
  if (a.ruleId !== b.ruleId) return a.ruleId < b.ruleId ? -1 : 1;
  if (a.message !== b.message) return a.message < b.message ? -1 : 1;
  return 0;
}

function flattenEnabledDiagnostics(
  runs: readonly ExternalDiagnosticRunResult[],
  enabledCategories: ReadonlySet<ExternalCheckCategory>,
): ExternalDiagnosticItem[] {
  const items: ExternalDiagnosticItem[] = [];
  for (const run of runs) {
    for (const diag of run.diagnostics) {
      if (enabledCategories.has(diag.category)) items.push(diag);
    }
  }
  return items;
}

interface MutableCategoryCounters {
  baselineCount: number;
  candidateCount: number;
  netNewCount: number;
}

function createMutableCategoryMap(): Record<ExternalCheckCategory, MutableCategoryCounters> {
  return {
    lint: { baselineCount: 0, candidateCount: 0, netNewCount: 0 },
    security: { baselineCount: 0, candidateCount: 0, netNewCount: 0 },
    architecture_rule: { baselineCount: 0, candidateCount: 0, netNewCount: 0 },
  };
}

function toReadonlyCategorySummary(
  counters: Record<ExternalCheckCategory, MutableCategoryCounters>,
): Readonly<Record<ExternalCheckCategory, ExternalCheckCategorySummary>> {
  return {
    lint: { ...counters.lint },
    security: { ...counters.security },
    architecture_rule: { ...counters.architecture_rule },
  };
}

export function diffExternalDiagnostics(
  baselineRuns: readonly ExternalDiagnosticRunResult[],
  candidateRuns: readonly ExternalDiagnosticRunResult[],
  policy: ExternalChecksGatePolicy,
): ExternalCheckDiffResult {
  const enabledSet = new Set<ExternalCheckCategory>(policy.enabledCategories);
  const baselineItems = flattenEnabledDiagnostics(baselineRuns, enabledSet);
  const candidateItems = flattenEnabledDiagnostics(candidateRuns, enabledSet);
  const counters = createMutableCategoryMap();
  const baselineCounts = new Map<string, number>();

  for (const item of baselineItems) {
    counters[item.category].baselineCount += 1;
    const key = buildExternalDiagnosticKey(item);
    baselineCounts.set(key, (baselineCounts.get(key) ?? 0) + 1);
  }

  const netNewViolations: ExternalDiagnosticItem[] = [];
  for (const item of candidateItems) {
    counters[item.category].candidateCount += 1;
    const key = buildExternalDiagnosticKey(item);
    const remaining = baselineCounts.get(key) ?? 0;
    if (remaining > 0) {
      baselineCounts.set(key, remaining - 1);
    } else {
      counters[item.category].netNewCount += 1;
      netNewViolations.push(item);
    }
  }

  netNewViolations.sort(compareExternalDiagnostics);
  return {
    passed: netNewViolations.length === 0,
    totalBaselineCount: baselineItems.length,
    totalCandidateCount: candidateItems.length,
    totalNetNewCount: netNewViolations.length,
    byCategory: toReadonlyCategorySummary(counters),
    netNewViolations,
  };
}

function toToolStatus(code: ExternalCheckSkippedToolNotice["reasonCode"]): ExternalCheckToolStatus {
  if (code === "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED") return "skipped_auth_required";
  if (code === "EXTERNAL_CHECK_FAILED") return "failed_execution";
  return "skipped_unavailable";
}

export function toSkippedToolSummaries(
  skipped: readonly ExternalCheckSkippedToolNotice[],
): ExternalCheckToolSummary[] {
  return skipped.map((notice) => ({
    tool: notice.toolId,
    toolVersion: null,
    category: notice.category,
    trustLevel: notice.trustLevel,
    status: toToolStatus(notice.reasonCode),
    baselineCount: null,
    candidateCount: null,
    netNewCount: 0,
    detail: notice.detail,
  }));
}

export function toExecutedToolSummaries(
  pairedBaseline: readonly ExternalDiagnosticRunResult[],
  pairedCandidate: readonly ExternalDiagnosticRunResult[],
  netNew: readonly { readonly tool: string }[],
): ExternalCheckToolSummary[] {
  const baseCounts = new Map(pairedBaseline.map((r) => [r.tool, r.diagnostics.length]));
  const newCounts = new Map<string, number>();
  for (const item of netNew) {
    newCounts.set(item.tool, (newCounts.get(item.tool) ?? 0) + 1);
  }
  return pairedCandidate.map((run) => ({
    tool: run.tool,
    toolVersion: run.toolVersion,
    category: run.category,
    trustLevel: run.trustLevel,
    status: "executed",
    baselineCount: baseCounts.get(run.tool) ?? 0,
    candidateCount: run.diagnostics.length,
    netNewCount: newCounts.get(run.tool) ?? 0,
  }));
}

function detectConfigDriftIssue(
  base: ExternalDiagnosticRunResult,
  cand: ExternalDiagnosticRunResult,
): string | null {
  const baseCfgPath = base.configPath ?? null;
  const candCfgPath = cand.configPath ?? null;
  if (baseCfgPath !== candCfgPath) {
    return `External checker '${cand.tool}' configuration path drifted between baseline ('${baseCfgPath ?? "none"}') and candidate ('${candCfgPath ?? "none"}'); refusing to compare.`;
  }
  const baseCfgFp = base.configFingerprint ?? null;
  const candCfgFp = cand.configFingerprint ?? null;
  if (baseCfgFp !== candCfgFp) {
    const label = candCfgPath ?? baseCfgPath ?? "config";
    return `External checker '${cand.tool}' configuration content drifted between baseline and candidate ('${label}'); refusing to treat changed rules as zero net-new violations.`;
  }
  return null;
}

function detectRunComparabilityIssue(
  base: ExternalDiagnosticRunResult,
  cand: ExternalDiagnosticRunResult,
): string | null {
  if (base.truncated || cand.truncated) {
    const side = base.truncated ? "baseline" : "candidate";
    return `External checker '${cand.tool}' output was truncated (${side}); refusing to treat partial output as zero net-new violations.`;
  }
  const baseVersion = base.toolVersion ?? null;
  const candVersion = cand.toolVersion ?? null;
  if (baseVersion !== candVersion) {
    return `External checker '${cand.tool}' version drifted between baseline (${baseVersion ?? "unknown"}) and candidate (${candVersion ?? "unknown"}); refusing to compare.`;
  }
  return detectConfigDriftIssue(base, cand);
}

function makeFailedPairSummary(
  run: ExternalDiagnosticRunResult,
  detail: string,
  baselineCount: number | null,
  candidateCount: number | null,
): ExternalCheckToolSummary {
  return {
    tool: run.tool,
    toolVersion: run.toolVersion,
    category: run.category,
    trustLevel: run.trustLevel,
    status: "failed_execution",
    baselineCount,
    candidateCount,
    netNewCount: 0,
    detail,
  };
}

export function pairComparableExternalRuns(
  baselineRuns: readonly ExternalDiagnosticRunResult[],
  candidateRuns: readonly ExternalDiagnosticRunResult[],
): {
  readonly pairedBaseline: readonly ExternalDiagnosticRunResult[];
  readonly pairedCandidate: readonly ExternalDiagnosticRunResult[];
  readonly unpairedWarnings: readonly string[];
  readonly unpairedTools: readonly ExternalCheckToolSummary[];
  readonly driftDetected: boolean;
} {
  const baseMap = new Map(baselineRuns.map((run) => [run.tool, run]));
  const candMap = new Map(candidateRuns.map((run) => [run.tool, run]));
  const pairedBaseline: ExternalDiagnosticRunResult[] = [];
  const pairedCandidate: ExternalDiagnosticRunResult[] = [];
  const unpairedWarnings: string[] = [];
  const unpairedTools: ExternalCheckToolSummary[] = [];
  let driftDetected = false;

  for (const cand of candidateRuns) {
    const base = baseMap.get(cand.tool);
    if (base === undefined) {
      const msg = `External checker '${cand.tool}' succeeded on candidate without baseline run; skipped from net-new diff.`;
      unpairedWarnings.push(msg);
      unpairedTools.push(makeFailedPairSummary(cand, msg, null, cand.diagnostics.length));
      continue;
    }
    const driftIssue = detectRunComparabilityIssue(base, cand);
    if (driftIssue !== null) {
      driftDetected = true;
      unpairedWarnings.push(driftIssue);
      unpairedTools.push(makeFailedPairSummary(cand, driftIssue, base.diagnostics.length, cand.diagnostics.length));
      continue;
    }
    pairedBaseline.push(base);
    pairedCandidate.push(cand);
  }
  for (const base of baselineRuns) {
    if (candMap.has(base.tool)) continue;
    const msg = `External checker '${base.tool}' succeeded on baseline but produced no candidate run; refusing to treat missing run as zero net-new violations.`;
    unpairedWarnings.push(msg);
    unpairedTools.push(makeFailedPairSummary(base, msg, base.diagnostics.length, null));
  }
  return { pairedBaseline, pairedCandidate, unpairedWarnings, unpairedTools, driftDetected };
}
