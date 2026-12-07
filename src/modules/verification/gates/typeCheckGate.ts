import { diffTypeDiagnostics } from "../domain/typeCheckDiff.js";
import type {
  GateReasonCode,
  GateStatus,
  TypeCheckDiffResult,
  TypeCheckGateDetails,
  VerificationDiagnosticsSnapshot,
  VerificationGateReport,
  VerificationPolicy,
} from "../domain/verificationTypes.js";
import type { GateProviderError, TypeDiagnosticsProviderPort } from "../ports.js";

export interface TypeCheckGateInput {
  readonly provider: TypeDiagnosticsProviderPort;
  readonly policy: VerificationPolicy["typecheck"];
}

function buildUnavailableReport(
  mode: "diff" | "standalone",
  error: GateProviderError,
  side: "Baseline" | "Candidate",
  durationMs: number,
): VerificationGateReport {
  const isToolMissing = error.code === "TOOL_NOT_AVAILABLE" || error.code === "TOOLCHAIN_UNAVAILABLE";
  const details: TypeCheckGateDetails = {
    kind: "typecheck",
    mode,
    baselineErrorCount: null,
    candidateErrorCount: 0,
    preExistingErrorCount: 0,
    newErrorCount: 0,
    resolvedErrorCount: 0,
    newErrors: [],
    baselineDisclosed: false,
  };
  return {
    gateId: "typecheck",
    status: isToolMissing ? "skipped" : "inconclusive",
    reasonCode: isToolMissing ? "TOOL_NOT_AVAILABLE" : "DIAGNOSTICS_UNAVAILABLE",
    summary: `${side} type check diagnostics unavailable [${error.code}]: ${error.message}`,
    durationMs,
    warnings: [],
    details,
  };
}

interface TypeCheckOutcome {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly warnings: readonly string[];
  readonly baselineDisclosed: boolean;
}

function formatCheckLabel(analyzerName: string): string {
  return analyzerName.trim().length > 0 ? `Type check (${analyzerName})` : "Type check";
}

function evaluateStandaloneOutcome(
  diff: TypeCheckDiffResult,
  label: string,
): TypeCheckOutcome {
  if (diff.candidateErrorCount > 0) {
    return {
      status: "failed",
      reasonCode: "STANDALONE_TYPE_ERRORS",
      summary: `${label} failed with ${String(diff.candidateErrorCount)} error(s) in workspace.`,
      warnings: [],
      baselineDisclosed: false,
    };
  }
  return {
    status: "passed",
    reasonCode: "PASSED",
    summary: `${label} passed with 0 errors.`,
    warnings: [],
    baselineDisclosed: false,
  };
}

function evaluateDiffOutcome(
  diff: TypeCheckDiffResult,
  policy: VerificationPolicy["typecheck"],
  label: string,
): TypeCheckOutcome {
  if (diff.mode === "standalone") {
    return evaluateStandaloneOutcome(diff, label);
  }

  const baselineCount = diff.baselineErrorCount ?? 0;
  const baselineDisclosed = baselineCount > 0;
  const warnings = baselineDisclosed
    ? [
        `Baseline already contained ${String(baselineCount)} type check error(s) (${String(diff.preExistingErrors.length)} still present, ${String(diff.resolvedErrors.length)} resolved).`,
      ]
    : [];

  if (diff.newErrors.length > 0) {
    const baselineNote = baselineDisclosed
      ? ` (baseline already had ${String(baselineCount)} error(s))`
      : "";
    return {
      status: "failed",
      reasonCode: "NEW_TYPE_ERRORS",
      summary: `${label} failed: introduced ${String(diff.newErrors.length)} new error(s)${baselineNote}.`,
      warnings,
      baselineDisclosed,
    };
  }

  if (baselineDisclosed) {
    return {
      status: policy.failOnBaselineErrors ? "failed" : "passed",
      reasonCode: "BASELINE_ERRORS_DISCLOSED",
      summary: policy.failOnBaselineErrors
        ? `${label} blocked by policy: baseline contained ${String(baselineCount)} pre-existing error(s) and 0 new errors.`
        : `${label} passed with 0 new errors (disclosed ${String(baselineCount)} pre-existing baseline error(s)).`,
      warnings,
      baselineDisclosed: true,
    };
  }

  return {
    status: "passed",
    reasonCode: "PASSED",
    summary: `${label} passed with 0 baseline errors and 0 new errors.`,
    warnings: [],
    baselineDisclosed: false,
  };
}

export async function runTypeCheckGate(
  input: TypeCheckGateInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  const hasBaselineProvider = input.provider.collectBaseline !== undefined;
  const mode: "diff" | "standalone" = hasBaselineProvider ? "diff" : "standalone";

  let baselineSnapshot: VerificationDiagnosticsSnapshot | undefined;
  if (input.provider.collectBaseline !== undefined) {
    const baselineResult = await input.provider.collectBaseline();
    if (!baselineResult.ok) {
      return buildUnavailableReport(mode, baselineResult.error, "Baseline", Date.now() - startedAt);
    }
    baselineSnapshot = baselineResult.value;
  }

  const candidateResult = await input.provider.collectCandidate();
  if (!candidateResult.ok) {
    return buildUnavailableReport(mode, candidateResult.error, "Candidate", Date.now() - startedAt);
  }

  const diff = diffTypeDiagnostics(candidateResult.value, baselineSnapshot);
  const label = formatCheckLabel(candidateResult.value.analyzer.name);
  const outcome = evaluateDiffOutcome(diff, input.policy, label);

  const details: TypeCheckGateDetails = {
    kind: "typecheck",
    mode: diff.mode,
    baselineErrorCount: diff.baselineErrorCount,
    candidateErrorCount: diff.candidateErrorCount,
    preExistingErrorCount: diff.preExistingErrors.length,
    newErrorCount: diff.newErrors.length,
    resolvedErrorCount: diff.resolvedErrors.length,
    newErrors: diff.newErrors,
    baselineDisclosed: outcome.baselineDisclosed,
  };

  return {
    gateId: "typecheck",
    status: outcome.status,
    reasonCode: outcome.reasonCode,
    summary: outcome.summary,
    durationMs: Date.now() - startedAt,
    warnings: outcome.warnings,
    details,
  };
}
