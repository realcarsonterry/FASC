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
import type { TypeDiagnosticsProviderPort } from "../ports.js";

export interface TypeCheckGateInput {
  readonly provider: TypeDiagnosticsProviderPort;
  readonly policy: VerificationPolicy["typecheck"];
}

function buildUnavailableReport(
  mode: "diff" | "standalone",
  message: string,
  durationMs: number,
): VerificationGateReport {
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
    status: "inconclusive",
    reasonCode: "DIAGNOSTICS_UNAVAILABLE",
    summary: message,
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

function evaluateStandaloneOutcome(diff: TypeCheckDiffResult): TypeCheckOutcome {
  if (diff.candidateErrorCount > 0) {
    return {
      status: "failed",
      reasonCode: "STANDALONE_TYPE_ERRORS",
      summary: `TypeScript check failed with ${String(diff.candidateErrorCount)} error(s) in workspace.`,
      warnings: [],
      baselineDisclosed: false,
    };
  }
  return {
    status: "passed",
    reasonCode: "PASSED",
    summary: "TypeScript check passed with 0 errors.",
    warnings: [],
    baselineDisclosed: false,
  };
}

function evaluateDiffOutcome(
  diff: TypeCheckDiffResult,
  policy: VerificationPolicy["typecheck"],
): TypeCheckOutcome {
  if (diff.mode === "standalone") {
    return evaluateStandaloneOutcome(diff);
  }

  const baselineCount = diff.baselineErrorCount ?? 0;
  const baselineDisclosed = baselineCount > 0;
  const warnings = baselineDisclosed
    ? [
        `Baseline already contained ${String(baselineCount)} TypeScript error(s) (${String(diff.preExistingErrors.length)} still present, ${String(diff.resolvedErrors.length)} resolved).`,
      ]
    : [];

  if (diff.newErrors.length > 0) {
    const baselineNote = baselineDisclosed
      ? ` (baseline already had ${String(baselineCount)} error(s))`
      : "";
    return {
      status: "failed",
      reasonCode: "NEW_TYPE_ERRORS",
      summary: `TypeScript check failed: introduced ${String(diff.newErrors.length)} new error(s)${baselineNote}.`,
      warnings,
      baselineDisclosed,
    };
  }

  if (baselineDisclosed) {
    return {
      status: policy.failOnBaselineErrors ? "failed" : "passed",
      reasonCode: "BASELINE_ERRORS_DISCLOSED",
      summary: policy.failOnBaselineErrors
        ? `TypeScript check blocked by policy: baseline contained ${String(baselineCount)} pre-existing error(s) and 0 new errors.`
        : `TypeScript check passed with 0 new errors (disclosed ${String(baselineCount)} pre-existing baseline error(s)).`,
      warnings,
      baselineDisclosed: true,
    };
  }

  return {
    status: "passed",
    reasonCode: "PASSED",
    summary: "TypeScript check passed with 0 baseline errors and 0 new errors.",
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
      return buildUnavailableReport(
        mode,
        `Baseline TypeScript diagnostics unavailable [${baselineResult.error.code}]: ${baselineResult.error.message}`,
        Date.now() - startedAt,
      );
    }
    baselineSnapshot = baselineResult.value;
  }

  const candidateResult = await input.provider.collectCandidate();
  if (!candidateResult.ok) {
    return buildUnavailableReport(
      mode,
      `Candidate TypeScript diagnostics unavailable [${candidateResult.error.code}]: ${candidateResult.error.message}`,
      Date.now() - startedAt,
    );
  }

  const diff = diffTypeDiagnostics(candidateResult.value, baselineSnapshot);
  const outcome = evaluateDiffOutcome(diff, input.policy);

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
