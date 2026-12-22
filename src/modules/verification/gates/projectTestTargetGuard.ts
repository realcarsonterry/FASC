import type { ProjectTestCommandSpec } from "../../../languages/contracts/public.js";
import {
  MANAGED_SERVICE_RESERVED_ENV_KEYS,
  validatePassEnvKeys,
} from "../domain/testTargetPolicy.js";
import type {
  ManagedServicePreparationOutcome,
  TestTarget,
  VerificationProvenance,
  VerificationTargetBinding,
} from "../domain/testTargetTypes.js";
import type {
  ExecutionAuthorization,
  GateReasonCode,
  GateStatus,
  ProjectTestEnvironmentFingerprint,
  ProjectTestGateDetails,
  VerificationGateReport,
} from "../domain/verificationTypes.js";
import { createFallbackDetails } from "../gateFallbacks.js";
import type { ControlledProcessError, ControlledProcessResult } from "../ports.js";
import {
  UNVERIFIED_TARGET_LIMITATION,
  buildVerificationProvenance,
  readPassEnvValuesForRedaction,
  sanitizeOutputAndSecrets,
} from "./projectTestProvenance.js";

export interface ResolvedProvenanceBase {
  readonly testTarget: TestTarget;
  readonly candidateFingerprint: string;
  readonly toolchainFingerprint: string;
  readonly policyFingerprint: string;
}

export function makeProjectTestDetails(
  overrides: Partial<ProjectTestGateDetails>,
): ProjectTestGateDetails {
  return { ...(createFallbackDetails("project_tests") as ProjectTestGateDetails), ...overrides };
}

export function makeProjectTestProvenance(
  base: ResolvedProvenanceBase,
  targetBinding: VerificationTargetBinding,
  limitations: readonly string[] = [],
): VerificationProvenance {
  return buildVerificationProvenance({
    candidateFingerprint: base.candidateFingerprint,
    toolchainFingerprint: base.toolchainFingerprint,
    policyFingerprint: base.policyFingerprint,
    targetBinding,
    limitations,
  });
}

export function buildStaticProjectTestReport(
  status: GateStatus,
  reasonCode: GateReasonCode,
  summary: string,
  durationMs: number,
  detailOverrides: Partial<ProjectTestGateDetails> = {},
): VerificationGateReport {
  return {
    gateId: "project_tests",
    status,
    reasonCode,
    summary,
    durationMs,
    warnings: [],
    details: makeProjectTestDetails(detailOverrides),
  };
}

function buildUnverifiedTargetReport(
  status: GateStatus,
  reasonCode: GateReasonCode,
  summary: string,
  provenanceBase: ResolvedProvenanceBase,
  durationMs: number,
): VerificationGateReport {
  return buildStaticProjectTestReport(status, reasonCode, summary, durationMs, {
    testTarget: provenanceBase.testTarget,
    provenance: makeProjectTestProvenance(provenanceBase, "unverified", [
      UNVERIFIED_TARGET_LIMITATION,
    ]),
  });
}

function evaluateManagedServiceOutcomeGuard(
  target: Extract<TestTarget, { readonly kind: "managed-service" }>,
  outcome: ManagedServicePreparationOutcome | undefined,
  provenanceBase: ResolvedProvenanceBase,
  durationMs: number,
  sanitizeRoots: readonly string[],
  secretValues: readonly string[],
): VerificationGateReport | null {
  if (outcome === undefined) {
    return buildUnverifiedTargetReport(
      "failed",
      "TEST_TARGET_UNVERIFIED",
      `Managed service profile '${target.profileId}' was not started or verified; refusing to fall back to any existing service.`,
      provenanceBase,
      durationMs,
    );
  }
  if (outcome.status === "ready") {
    return null;
  }
  const cleanMessage = sanitizeOutputAndSecrets(outcome.message, sanitizeRoots, secretValues, 2_000);
  if (outcome.status === "needs_approval") {
    return buildUnverifiedTargetReport(
      "needs_approval",
      "EXECUTION_AUTHORIZATION_REQUIRED",
      cleanMessage,
      provenanceBase,
      durationMs,
    );
  }
  return buildUnverifiedTargetReport(
    "failed",
    "TEST_TARGET_UNVERIFIED",
    cleanMessage,
    provenanceBase,
    durationMs,
  );
}

export function evaluatePreExecutionTargetGuards(params: {
  readonly passEnvKeys: readonly string[];
  readonly sanitizeRoots?: readonly string[];
  readonly authorization?: ExecutionAuthorization;
  readonly managedServiceOutcome?: ManagedServicePreparationOutcome;
  readonly provenanceBase: ResolvedProvenanceBase;
  readonly startedAt: number;
}): VerificationGateReport | readonly string[] {
  const { provenanceBase } = params;
  const elapsed = (): number => Date.now() - params.startedAt;
  const sanitizeRoots = params.sanitizeRoots ?? [];
  const secretValues = readPassEnvValuesForRedaction(params.passEnvKeys);
  const reservedKeys =
    provenanceBase.testTarget.kind === "managed-service"
      ? params.managedServiceOutcome?.status === "ready"
        ? params.managedServiceOutcome.reservedEnvKeys
        : MANAGED_SERVICE_RESERVED_ENV_KEYS
      : [];

  const passEnvCheck = validatePassEnvKeys({
    requestedKeys: params.passEnvKeys,
    targetProcess: "project_tests",
    reservedKeys,
    platform: process.platform,
    ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
  });
  if (!passEnvCheck.ok) {
    const isUnauthorized = passEnvCheck.error.code === "ENV_PASSTHROUGH_UNAUTHORIZED";
    return buildUnverifiedTargetReport(
      isUnauthorized ? "needs_approval" : "failed",
      isUnauthorized ? "EXECUTION_AUTHORIZATION_REQUIRED" : "TEST_TARGET_UNVERIFIED",
      sanitizeOutputAndSecrets(passEnvCheck.error.message, sanitizeRoots, secretValues, 2_000),
      provenanceBase,
      elapsed(),
    );
  }

  if (provenanceBase.testTarget.kind === "external-service") {
    const refNote =
      provenanceBase.testTarget.proofRef !== undefined
        ? ` Unverifiable proofRef '${provenanceBase.testTarget.proofRef}' cannot establish candidate identity.`
        : " No verifiable candidate proof was provided.";
    return buildUnverifiedTargetReport(
      "failed",
      "TEST_TARGET_UNVERIFIED",
      `External service test target is unverified and cannot satisfy project_tests.${refNote} Use 'managed-service' to build and prove execution against the candidate worktree.`,
      provenanceBase,
      elapsed(),
    );
  }

  if (provenanceBase.testTarget.kind === "managed-service") {
    const managedBlocker = evaluateManagedServiceOutcomeGuard(
      provenanceBase.testTarget,
      params.managedServiceOutcome,
      provenanceBase,
      elapsed(),
      sanitizeRoots,
      secretValues,
    );
    if (managedBlocker !== null) return managedBlocker;
  }

  return passEnvCheck.value;
}

export function mapProcessErrorReport(
  error: ControlledProcessError,
  spec: ProjectTestCommandSpec,
  envFingerprint: ProjectTestEnvironmentFingerprint,
  provenanceBase: ResolvedProvenanceBase,
  durationMs: number,
  sanitizeRoots: readonly string[] = [],
  secretValues: readonly string[] = [],
): VerificationGateReport {
  const reasonCode: GateReasonCode =
    error.code === "ALREADY_ABORTED"
      ? "TEST_ABORTED"
      : error.code === "INVALID_ENV_OVERRIDE"
        ? "GATE_UNEXPECTED_ERROR"
        : "TEST_RUNNER_UNAVAILABLE";
  return buildStaticProjectTestReport(
    "inconclusive",
    reasonCode,
    sanitizeOutputAndSecrets(
      `Project tests could not be executed [${error.code}]: ${error.message}`,
      sanitizeRoots,
      secretValues,
      2_000,
    ),
    durationMs,
    {
      scriptPresent: true,
      testScript: spec.runnerLabel,
      authorized: true,
      commandDisplay: spec.display,
      terminationReason: error.code === "ALREADY_ABORTED" ? "aborted" : null,
      durationMs,
      environmentFingerprint: envFingerprint,
      testTarget: provenanceBase.testTarget,
      provenance: makeProjectTestProvenance(provenanceBase, "unverified", [
        UNVERIFIED_TARGET_LIMITATION,
      ]),
    },
  );
}

export function classifyProcessOutcome(output: ControlledProcessResult): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
} {
  const ms = `${String(output.durationMs)}ms`;
  if (output.timedOut) {
    return {
      status: "failed",
      reasonCode: "TEST_TIMEOUT",
      summary: `Project tests timed out after ${ms} and the process tree was terminated.`,
    };
  }
  if (output.aborted) {
    return {
      status: "inconclusive",
      reasonCode: "TEST_ABORTED",
      summary: `Project tests were aborted after ${ms}.`,
    };
  }
  if (output.exitCode === 0) {
    return {
      status: "passed",
      reasonCode: "PASSED",
      summary: `Project tests passed (exit code 0 in ${ms}).`,
    };
  }
  return {
    status: "failed",
    reasonCode: "TEST_EXIT_NON_ZERO",
    summary: `Project tests failed with exit code ${String(output.exitCode ?? "null")} in ${ms}.`,
  };
}
