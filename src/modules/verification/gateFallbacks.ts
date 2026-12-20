import { createEmptyExternalCheckCategorySummary } from "./domain/externalChecksTypes.js";
import type {
  GateReasonCode,
  GateStatus,
  PublicApiGateDetails,
  VerificationGateDetails,
  VerificationGateId,
  VerificationGateReport,
} from "./domain/verificationTypes.js";

/** Declarative fallback for a Public API gate that never captured any snapshot. */
const PUBLIC_API_FALLBACK_DETAILS: PublicApiGateDetails = {
  kind: "public_api",
  mode: "baseline_missing",
  candidateExportCount: null,
  scopeMode: null,
  coverage: null,
  uncoveredExports: [],
  added: [],
  removed: [],
  changed: [],
  compilerMismatch: null,
  incomparableReason: null,
  incomparableDetail: null,
};

export function createFallbackDetails(gateId: VerificationGateId): VerificationGateDetails {
  switch (gateId) {
    case "typecheck":
      return {
        kind: "typecheck",
        mode: "standalone",
        baselineErrorCount: null,
        candidateErrorCount: 0,
        preExistingErrorCount: 0,
        newErrorCount: 0,
        resolvedErrorCount: 0,
        newErrors: [],
        baselineDisclosed: false,
      };
    case "public_api":
      return PUBLIC_API_FALLBACK_DETAILS;
    case "architecture_fitness":
      return {
        kind: "architecture_fitness",
        mode: "baseline_missing",
        baselineCycleCount: null,
        candidateCycleCount: null,
        cycleDelta: null,
        netEscapeHatchDeltas: {},
        violations: [],
      };
    case "external_checks":
      return {
        kind: "external_checks",
        mode: "no_tools_available",
        totalBaselineCount: null,
        totalCandidateCount: null,
        netNewCount: 0,
        byCategory: createEmptyExternalCheckCategorySummary(),
        tools: [],
        netNewViolations: [],
        limitations: [],
      };
    case "project_tests":
      return {
        kind: "project_tests",
        scriptPresent: false,
        testScript: null,
        authorized: false,
        commandDisplay: null,
        exitCode: null,
        signal: null,
        terminationReason: null,
        timedOut: false,
        durationMs: null,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutSummary: "",
        stderrSummary: "",
        environmentFingerprint: null,
      };
  }
}

export function buildSyntheticGateReport(params: {
  readonly gateId: VerificationGateId;
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly durationMs: number;
}): VerificationGateReport {
  return {
    gateId: params.gateId,
    status: params.status,
    reasonCode: params.reasonCode,
    summary: params.summary,
    durationMs: params.durationMs,
    warnings: [],
    details: createFallbackDetails(params.gateId),
  };
}
