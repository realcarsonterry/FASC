import {
  createEmptyExternalCheckCategorySummary,
  type ExternalCheckSkippedToolNotice,
  type ExternalCheckToolSummary,
  type ExternalChecksGateDetails,
  type ExternalChecksGatePolicy,
  type VerificationExternalChecksSnapshot,
} from "../domain/externalChecksTypes.js";
import {
  diffExternalDiagnostics,
  pairComparableExternalRuns,
  toExecutedToolSummaries,
  toSkippedToolSummaries,
} from "../domain/externalDiagnosticDiff.js";
import type {
  GateReasonCode,
  GateStatus,
  VerificationGateReport,
} from "../domain/verificationTypes.js";
import type { ExternalChecksProviderPort, GateProviderError } from "../ports.js";

export interface ExternalChecksGateInput {
  readonly provider: ExternalChecksProviderPort;
  readonly policy: ExternalChecksGatePolicy;
}

function dedupeStrings(items: readonly string[]): readonly string[] {
  return [...new Set(items.filter((item) => item.trim().length > 0))];
}

function mergeSkippedNotices(
  baseline: readonly ExternalCheckSkippedToolNotice[],
  candidate: readonly ExternalCheckSkippedToolNotice[],
): readonly ExternalCheckSkippedToolNotice[] {
  const byTool = new Map<string, ExternalCheckSkippedToolNotice>();
  for (const item of [...baseline, ...candidate]) {
    if (!byTool.has(item.toolId)) byTool.set(item.toolId, item);
  }
  return [...byTool.values()];
}

function buildNonDiffReport(params: {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly mode: ExternalChecksGateDetails["mode"];
  readonly tools: readonly ExternalCheckToolSummary[];
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
  readonly durationMs: number;
}): VerificationGateReport {
  return {
    gateId: "external_checks",
    status: params.status,
    reasonCode: params.reasonCode,
    summary: params.summary,
    durationMs: params.durationMs,
    warnings: dedupeStrings(params.warnings),
    details: {
      kind: "external_checks",
      mode: params.mode,
      totalBaselineCount: null,
      totalCandidateCount: null,
      netNewCount: 0,
      byCategory: createEmptyExternalCheckCategorySummary(),
      tools: params.tools,
      netNewViolations: [],
      limitations: dedupeStrings(params.limitations),
    },
  };
}

function buildNoToolsReport(
  skippedTools: readonly ExternalCheckSkippedToolNotice[],
  warnings: readonly string[],
  limitations: readonly string[],
  durationMs: number,
): VerificationGateReport {
  const hasAuthSkip = skippedTools.some(
    (tool) => tool.reasonCode === "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED",
  );
  return buildNonDiffReport({
    status: "skipped",
    reasonCode: hasAuthSkip ? "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED" : "TOOL_NOT_AVAILABLE",
    summary: hasAuthSkip
      ? "External checks skipped because executable repository configuration requires explicit authorization."
      : "External checks skipped because no supported external checker tools are available.",
    mode: "no_tools_available",
    tools: toSkippedToolSummaries(skippedTools),
    warnings,
    limitations: [...limitations, ...skippedTools.map((t) => `[${t.toolId}] ${t.detail}`)],
    durationMs,
  });
}

function evaluateSnapshots(
  baseline: VerificationExternalChecksSnapshot,
  candidate: VerificationExternalChecksSnapshot,
  policy: ExternalChecksGatePolicy,
  durationMs: number,
): VerificationGateReport {
  const skippedTools = mergeSkippedNotices(baseline.skippedTools, candidate.skippedTools);
  const { pairedBaseline, pairedCandidate, unpairedWarnings, unpairedTools } =
    pairComparableExternalRuns(baseline.runs, candidate.runs);
  const warnings = dedupeStrings([...baseline.warnings, ...candidate.warnings, ...unpairedWarnings]);
  const limitations = dedupeStrings([
    ...baseline.limitations,
    ...candidate.limitations,
    ...pairedBaseline.flatMap((r) => r.limitations),
    ...pairedCandidate.flatMap((r) => r.limitations),
    ...unpairedWarnings,
    ...skippedTools.map((t) => `[${t.toolId}] ${t.detail}`),
  ]);
  if (pairedCandidate.length === 0) {
    return buildNoToolsReport(skippedTools, warnings, limitations, durationMs);
  }

  const diff = diffExternalDiagnostics(pairedBaseline, pairedCandidate, policy);
  const details: ExternalChecksGateDetails = {
    kind: "external_checks",
    mode: "diff",
    totalBaselineCount: diff.totalBaselineCount,
    totalCandidateCount: diff.totalCandidateCount,
    netNewCount: diff.totalNetNewCount,
    byCategory: diff.byCategory,
    tools: [
      ...toExecutedToolSummaries(pairedBaseline, pairedCandidate, diff.netNewViolations),
      ...unpairedTools,
      ...toSkippedToolSummaries(skippedTools),
    ],
    netNewViolations: diff.netNewViolations,
    limitations,
  };

  return {
    gateId: "external_checks",
    status: diff.passed ? "passed" : "failed",
    reasonCode: diff.passed ? "PASSED" : "NEW_EXTERNAL_CHECK_VIOLATIONS",
    summary: diff.passed
      ? `External checks passed with 0 net-new violations across ${String(pairedCandidate.length)} checker(s) (${String(diff.totalBaselineCount)} baseline -> ${String(diff.totalCandidateCount)} candidate).`
      : `External checks gate blocked with ${String(diff.totalNetNewCount)} net-new violation(s) across ${String(pairedCandidate.length)} checker(s).`,
    durationMs,
    warnings,
    details,
  };
}

function mapProviderFailure(
  side: "Baseline" | "Candidate",
  error: GateProviderError,
  durationMs: number,
): VerificationGateReport {
  const msg = `${side} external checks snapshot failed [${error.code}]: ${error.message}`;
  return buildNonDiffReport({
    status: "skipped",
    reasonCode: "TOOL_NOT_AVAILABLE",
    summary: msg,
    mode: "no_tools_available",
    tools: [],
    warnings: [msg],
    limitations: [msg],
    durationMs,
  });
}

export async function runExternalChecksGate(
  input: ExternalChecksGateInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  const cand = await input.provider.collectCandidate();
  if (!cand.ok) return mapProviderFailure("Candidate", cand.error, Date.now() - startedAt);
  if (input.provider.collectBaseline === undefined) {
    return buildNonDiffReport({
      status: "skipped",
      reasonCode: "NO_BASELINE_SNAPSHOT",
      summary: "External checks diff skipped because no baseline snapshot was provided.",
      mode: "baseline_missing",
      tools: toSkippedToolSummaries(cand.value.skippedTools),
      warnings: cand.value.warnings,
      limitations: cand.value.limitations,
      durationMs: Date.now() - startedAt,
    });
  }
  const base = await input.provider.collectBaseline();
  if (!base.ok) return mapProviderFailure("Baseline", base.error, Date.now() - startedAt);
  return evaluateSnapshots(base.value, cand.value, input.policy, Date.now() - startedAt);
}
