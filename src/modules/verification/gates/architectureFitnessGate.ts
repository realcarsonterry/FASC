import { evaluateArchitectureFitnessDiff } from "../domain/architectureFitnessDiff.js";
import { createZeroEscapeHatchDeltas } from "../domain/architectureFitnessTypes.js";
import type {
  ArchitectureFitnessGateDetails,
  ArchitectureFitnessGatePolicy,
  GateReasonCode,
  GateStatus,
  VerificationGateReport,
} from "../domain/verificationTypes.js";
import type { ArchitectureFitnessProviderPort, GateProviderError } from "../ports.js";

export interface ArchitectureFitnessGateInput {
  readonly provider: ArchitectureFitnessProviderPort;
  readonly policy: ArchitectureFitnessGatePolicy;
}

function buildNonDiffReport(params: {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly mode: "diff" | "baseline_missing";
  readonly candidateCycleCount: number | null;
  readonly durationMs: number;
}): VerificationGateReport {
  const details: ArchitectureFitnessGateDetails = {
    kind: "architecture_fitness",
    mode: params.mode,
    baselineCycleCount: null,
    candidateCycleCount: params.candidateCycleCount,
    cycleDelta: null,
    netEscapeHatchDeltas: createZeroEscapeHatchDeltas(),
    violations: [],
  };
  return {
    gateId: "architecture_fitness",
    status: params.status,
    reasonCode: params.reasonCode,
    summary: params.summary,
    durationMs: params.durationMs,
    warnings: [],
    details,
  };
}

function mapProviderFailure(
  side: "Baseline" | "Candidate",
  error: GateProviderError,
  hasBaselineProvider: boolean,
  durationMs: number,
): VerificationGateReport {
  return buildNonDiffReport({
    status: "inconclusive",
    reasonCode: "ARCHITECTURE_FITNESS_UNAVAILABLE",
    summary: `${side} architecture fitness snapshot unavailable [${error.code}]: ${error.message}`,
    mode: hasBaselineProvider ? "diff" : "baseline_missing",
    candidateCycleCount: null,
    durationMs,
  });
}

export async function runArchitectureFitnessGate(
  input: ArchitectureFitnessGateInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  const hasBaselineProvider = input.provider.captureBaseline !== undefined;

  const candidateResult = await input.provider.captureCandidate();
  if (!candidateResult.ok) {
    return mapProviderFailure(
      "Candidate",
      candidateResult.error,
      hasBaselineProvider,
      Date.now() - startedAt,
    );
  }

  const candidateSnapshot = candidateResult.value;
  if (input.provider.captureBaseline === undefined) {
    return buildNonDiffReport({
      status: "skipped",
      reasonCode: "NO_BASELINE_SNAPSHOT",
      summary: `Architecture fitness diff skipped because no baseline snapshot was provided (candidate cycles=${String(candidateSnapshot.cycleCount)}).`,
      mode: "baseline_missing",
      candidateCycleCount: candidateSnapshot.cycleCount,
      durationMs: Date.now() - startedAt,
    });
  }

  const baselineResult = await input.provider.captureBaseline();
  if (!baselineResult.ok) {
    return mapProviderFailure(
      "Baseline",
      baselineResult.error,
      hasBaselineProvider,
      Date.now() - startedAt,
    );
  }

  const diff = evaluateArchitectureFitnessDiff(
    baselineResult.value,
    candidateSnapshot,
    input.policy,
  );
  const details: ArchitectureFitnessGateDetails = {
    kind: "architecture_fitness",
    mode: "diff",
    baselineCycleCount: diff.baselineCycleCount,
    candidateCycleCount: diff.candidateCycleCount,
    cycleDelta: diff.cycleDelta,
    netEscapeHatchDeltas: diff.netEscapeHatchDeltas,
    violations: diff.violations,
  };

  if (!diff.passed) {
    return {
      gateId: "architecture_fitness",
      status: "failed",
      reasonCode: diff.primaryReasonCode,
      summary: `Architecture fitness gate blocked with ${String(diff.violations.length)} violation(s) (${diff.primaryReasonCode}); cycles ${String(diff.baselineCycleCount)} -> ${String(diff.candidateCycleCount)}.`,
      durationMs: Date.now() - startedAt,
      warnings: diff.warnings,
      details,
    };
  }

  return {
    gateId: "architecture_fitness",
    status: "passed",
    reasonCode: "PASSED",
    summary: `Architecture fitness checks passed with 0 violations (cycles ${String(diff.baselineCycleCount)} -> ${String(diff.candidateCycleCount)}).`,
    durationMs: Date.now() - startedAt,
    warnings: diff.warnings,
    details,
  };
}
