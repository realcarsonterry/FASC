import path from "node:path";
import { readTestExecutionEvidence } from "../domain/testExecutionEvidence.js";
import type { TestExecutionEvidence } from "../domain/testExecutionEvidence.js";
import type { ProjectTestCommandSpec } from "../../../languages/contracts/public.js";
import type {
  CandidateDriftCheckResult,
  ManagedServicePreparationOutcome,
  VerificationTargetBinding,
} from "../domain/testTargetTypes.js";
import type {
  GateReasonCode,
  GateStatus,
  ProjectTestEnvironmentFingerprint,
  VerificationGateReport,
  VerificationPolicy,
} from "../domain/verificationTypes.js";
import type { ControlledProcessResult } from "../ports.js";
import {
  SELF_CONTAINED_PROVENANCE_LIMITATION,
  UNVERIFIED_TARGET_LIMITATION,
  evaluateManagedServicePostTestProof,
  formatDriftFailureSummary,
  sanitizeOutputAndSecrets,
} from "./projectTestProvenance.js";
import {
  classifyProcessOutcome,
  makeProjectTestDetails,
  makeProjectTestProvenance,
} from "./projectTestTargetGuard.js";
import type { ResolvedProvenanceBase } from "./projectTestTargetGuard.js";

export function mergeGateEnvOverrides(
  specEnv: Readonly<Record<string, string>> | undefined,
  inputEnv: Readonly<Record<string, string>> | undefined,
  managedEnv: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const merged: Record<string, string> = {
    CI: "true",
    NO_COLOR: "1",
    ...(specEnv ?? {}),
    ...(inputEnv ?? {}),
    ...(managedEnv ?? {}),
  };
  const specPy = specEnv?.PYTHONPATH?.trim() ?? "";
  const inputPy = inputEnv?.PYTHONPATH?.trim() ?? "";
  if (specPy.length > 0 && inputPy.length > 0) {
    const combined = [...specPy.split(path.delimiter), ...inputPy.split(path.delimiter)]
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    merged.PYTHONPATH = [...new Set(combined)].join(path.delimiter);
  }
  return merged;
}

export function evaluateFinalTestOutcome(params: {
  readonly output: ControlledProcessResult;
  readonly driftResult: CandidateDriftCheckResult | null;
  readonly managedReady: Extract<ManagedServicePreparationOutcome, { readonly status: "ready" }> | undefined;
  readonly expectedCandidateFingerprint: string;
}): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly targetBinding: VerificationTargetBinding;
  readonly limitations: readonly string[];
} {
  const baseOutcome = classifyProcessOutcome(params.output);
  if (params.driftResult !== null && params.driftResult.drifted) {
    return {
      status: "failed",
      reasonCode: "CANDIDATE_DRIFT",
      summary: formatDriftFailureSummary(params.driftResult),
      targetBinding: "unverified",
      limitations: [UNVERIFIED_TARGET_LIMITATION],
    };
  }
  if (params.managedReady !== undefined) {
    return evaluateManagedServicePostTestProof({
      managedOutcome: params.managedReady,
      expectedCandidateFingerprint: params.expectedCandidateFingerprint,
      baseOutcome,
    });
  }
  return {
    ...baseOutcome,
    targetBinding: "local",
    limitations: [SELF_CONTAINED_PROVENANCE_LIMITATION],
  };
}

type TestOutcome = ReturnType<typeof evaluateFinalTestOutcome>;

function enforceEvidence(outcome: TestOutcome, evidence: TestExecutionEvidence, strict: boolean): TestOutcome {
  if (outcome.status !== "passed") return outcome;
  if (evidence.evidenceKind === "invalid_report") {
    return { ...outcome, status: "inconclusive", reasonCode: "TEST_REPORT_INVALID",
      summary: "Test counts are malformed, incomplete or inconsistent." };
  }
  if (evidence.executedTests === 0) {
    return { ...outcome, status: "failed", reasonCode: "NO_TESTS_EXECUTED",
      summary: "Test runner reported zero executed tests." };
  }
  if (evidence.failedTests) {
    return { ...outcome, status: "failed", reasonCode: "TEST_REPORT_INVALID",
      summary: "Test failures were reported despite a successful exit code." };
  }
  if (evidence.executedTests !== null) return outcome;
  const limitation = "TEST_COUNT_UNVERIFIED: Only the exit status is known. No reliable test count was reported.";
  return {
    ...outcome, limitations: [...outcome.limitations, limitation],
    ...(strict ? { status: "inconclusive", reasonCode: "TEST_COUNT_UNVERIFIED", summary: limitation } : {}),
  };
}

export function buildExecutedTestReport(params: {
  readonly policy: VerificationPolicy["projectTests"];
  readonly spec: ProjectTestCommandSpec;
  readonly output: ControlledProcessResult;
  readonly finalOutcome: ReturnType<typeof evaluateFinalTestOutcome>;
  readonly envFingerprint: ProjectTestEnvironmentFingerprint;
  readonly provenanceBase: ResolvedProvenanceBase;
  readonly sanitizeRoots: readonly string[];
  readonly secretValues: readonly string[];
  readonly elapsed: number;
}): VerificationGateReport {
  const { policy, spec, output, sanitizeRoots, secretValues } = params;
  const executionEvidence = readTestExecutionEvidence(output);
  const finalOutcome = enforceEvidence(params.finalOutcome, executionEvidence, policy.requireTestEvidence === true);
  return {
    gateId: "project_tests",
    status: finalOutcome.status,
    reasonCode: finalOutcome.reasonCode,
    summary: sanitizeOutputAndSecrets(finalOutcome.summary, sanitizeRoots, secretValues, 2_000),
    durationMs: params.elapsed,
    warnings: output.outputTruncated
      ? ["Subprocess output exceeded configured byte cap and was truncated."]
      : [],
    details: makeProjectTestDetails({
      executionEvidence,
      scriptPresent: true,
      testScript: spec.runnerLabel,
      authorized: true,
      commandDisplay: spec.display,
      exitCode: output.exitCode,
      signal: output.signal,
      terminationReason: output.terminationReason,
      timedOut: output.timedOut,
      durationMs: output.durationMs,
      stdoutTruncated: output.stdoutTruncated,
      stderrTruncated: output.stderrTruncated,
      stdoutSummary: sanitizeOutputAndSecrets(output.stdout, sanitizeRoots, secretValues, policy.summaryMaxChars),
      stderrSummary: sanitizeOutputAndSecrets(output.stderr, sanitizeRoots, secretValues, policy.summaryMaxChars),
      environmentFingerprint: params.envFingerprint,
      testTarget: params.provenanceBase.testTarget,
      provenance: makeProjectTestProvenance(
        params.provenanceBase,
        finalOutcome.targetBinding,
        finalOutcome.limitations,
      ),
    }),
  };
}
