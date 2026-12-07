import type {
  LanguageCapabilityMatrix,
  RuntimeToolchainAvailability,
} from "../../languages/contracts/public.js";
import type { ProjectRootPath } from "../../shared/languageId.js";
import { buildActionableFeedback } from "./domain/actionableFeedback.js";
import { aggregateVerificationDecision } from "./domain/aggregateDecision.js";
import { resolveEffectiveVerificationPolicy } from "./domain/capabilityPolicy.js";
import type { ResolvePolicyOptions } from "./domain/capabilityPolicy.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  VERIFICATION_LIMITATIONS,
} from "./domain/verificationTypes.js";
import type {
  ExecutionAuthorization,
  GateStatus,
  VerificationGateId,
  VerificationGateReport,
  VerificationPolicy,
  VerificationReport,
} from "./domain/verificationTypes.js";
import { buildSyntheticGateReport } from "./gateFallbacks.js";
import { runArchitectureFitnessGate } from "./gates/architectureFitnessGate.js";
import { runProjectTestGate } from "./gates/projectTestGate.js";
import { runPublicApiGate } from "./gates/publicApiGate.js";
import { runTypeCheckGate } from "./gates/typeCheckGate.js";
import type {
  ArchitectureFitnessProviderPort,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
} from "./ports.js";

const GATE_EXECUTION_ORDER: readonly VerificationGateId[] = [
  "typecheck",
  "public_api",
  "architecture_fitness",
  "project_tests",
];

export interface RunVerificationPipelineInput {
  readonly workspacePath: string;
  readonly projectRootPath?: ProjectRootPath;
  readonly policy?: VerificationPolicy;
  readonly capabilityMatrix?: LanguageCapabilityMatrix;
  readonly runtimeToolchainAvailability?: RuntimeToolchainAvailability;
  readonly policyResolutionOptions?: ResolvePolicyOptions;
  readonly authorization?: ExecutionAuthorization;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly typeDiagnosticsProvider?: TypeDiagnosticsProviderPort;
  readonly publicApiProvider?: PublicApiProviderPort;
  readonly architectureFitnessProvider?: ArchitectureFitnessProviderPort;
  readonly testCommandResolver?: ProjectTestCommandResolverPort;
  readonly processRunner?: ProcessRunnerPort;
  readonly additionalLimitations?: readonly string[];
}

interface GateSkipNotice {
  readonly reasonCode: "TOOL_NOT_AVAILABLE" | "UNSUPPORTED_BY_LANGUAGE";
  readonly message: string;
}

function resolvePipelinePolicy(input: RunVerificationPipelineInput): {
  readonly policy: VerificationPolicy;
  readonly skipNotices: ReadonlyMap<VerificationGateId, GateSkipNotice>;
  readonly policyLimitations: readonly string[];
} {
  const basePolicy = input.policy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY;
  if (input.capabilityMatrix === undefined || input.runtimeToolchainAvailability === undefined) {
    return { policy: basePolicy, skipNotices: new Map(), policyLimitations: [] };
  }
  const resolved = resolveEffectiveVerificationPolicy(
    basePolicy,
    input.capabilityMatrix,
    input.runtimeToolchainAvailability,
    input.policyResolutionOptions ?? { mode: basePolicy.architectureFitness.mode ?? "refactor" },
  );
  const skipNotices = new Map<VerificationGateId, GateSkipNotice>();
  for (const notice of resolved.degradations) {
    if (notice.reasonCode === "TOOL_NOT_AVAILABLE" || notice.reasonCode === "UNSUPPORTED_BY_LANGUAGE") {
      skipNotices.set(notice.gateId, { reasonCode: notice.reasonCode, message: notice.message });
    }
  }
  return { policy: resolved.effectivePolicy, skipNotices, policyLimitations: resolved.limitations };
}

function missingProviderReport(
  gateId: VerificationGateId,
  reasonCode:
    | "DIAGNOSTICS_UNAVAILABLE"
    | "PUBLIC_API_UNAVAILABLE"
    | "ARCHITECTURE_FITNESS_UNAVAILABLE"
    | "TEST_RUNNER_UNAVAILABLE",
  providerLabel: string,
): VerificationGateReport {
  return buildSyntheticGateReport({
    gateId,
    status: "inconclusive",
    reasonCode,
    summary: `Gate '${gateId}' is enabled but no ${providerLabel} was provided.`,
    durationMs: 0,
  });
}

async function executeSingleGate(
  gateId: VerificationGateId,
  policy: VerificationPolicy,
  input: RunVerificationPipelineInput,
): Promise<VerificationGateReport> {
  if (gateId === "typecheck") {
    return input.typeDiagnosticsProvider !== undefined
      ? runTypeCheckGate({ provider: input.typeDiagnosticsProvider, policy: policy.typecheck })
      : missingProviderReport(gateId, "DIAGNOSTICS_UNAVAILABLE", "TypeDiagnosticsProviderPort");
  }
  if (gateId === "public_api") {
    return input.publicApiProvider !== undefined
      ? runPublicApiGate({ provider: input.publicApiProvider, policy: policy.publicApi })
      : missingProviderReport(gateId, "PUBLIC_API_UNAVAILABLE", "PublicApiProviderPort");
  }
  if (gateId === "architecture_fitness") {
    return input.architectureFitnessProvider !== undefined
      ? runArchitectureFitnessGate({
          provider: input.architectureFitnessProvider,
          policy: policy.architectureFitness,
        })
      : missingProviderReport(
          gateId,
          "ARCHITECTURE_FITNESS_UNAVAILABLE",
          "ArchitectureFitnessProviderPort",
        );
  }
  if (input.testCommandResolver === undefined) {
    return missingProviderReport(gateId, "TEST_RUNNER_UNAVAILABLE", "ProjectTestCommandResolverPort");
  }
  return runProjectTestGate({
    workspacePath: input.workspacePath,
    ...(input.projectRootPath !== undefined ? { projectRootPath: input.projectRootPath } : {}),
    testCommandResolver: input.testCommandResolver,
    policy: policy.projectTests,
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(input.processRunner !== undefined ? { processRunner: input.processRunner } : {}),
  });
}

async function runGateSafely(
  gateId: VerificationGateId,
  policy: VerificationPolicy,
  input: RunVerificationPipelineInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  try {
    return await executeSingleGate(gateId, policy, input);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown unexpected gate error.";
    return buildSyntheticGateReport({
      gateId,
      status: "inconclusive",
      reasonCode: "GATE_UNEXPECTED_ERROR",
      summary: `Gate '${gateId}' threw an unexpected error: ${message}`,
      durationMs: Date.now() - startedAt,
    });
  }
}

function summarizeGateStatuses(
  gates: readonly VerificationGateReport[],
): VerificationReport["summary"] {
  const counts: Record<GateStatus, number> = {
    passed: 0,
    failed: 0,
    skipped: 0,
    needs_approval: 0,
    inconclusive: 0,
  };
  for (const gate of gates) {
    counts[gate.status] += 1;
  }
  return {
    totalGates: gates.length,
    passed: counts.passed,
    failed: counts.failed,
    skipped: counts.skipped,
    needsApproval: counts.needs_approval,
    inconclusive: counts.inconclusive,
  };
}

export async function runVerificationPipeline(
  input: RunVerificationPipelineInput,
): Promise<VerificationReport> {
  const { policy, skipNotices, policyLimitations } = resolvePipelinePolicy(input);
  const reports: VerificationGateReport[] = [];
  let failedGateId: VerificationGateId | null = null;

  for (const gateId of GATE_EXECUTION_ORDER) {
    if (!policy.gates[gateId].enabled) {
      continue;
    }
    if (policy.failFast && failedGateId !== null) {
      reports.push(
        buildSyntheticGateReport({
          gateId,
          status: "skipped",
          reasonCode: "SHORT_CIRCUITED",
          summary: `Gate '${gateId}' skipped due to fail-fast after '${failedGateId}' failed.`,
          durationMs: 0,
        }),
      );
      continue;
    }
    const unavailableNotice = skipNotices.get(gateId);
    if (unavailableNotice !== undefined) {
      reports.push(
        buildSyntheticGateReport({
          gateId,
          status: "skipped",
          reasonCode: unavailableNotice.reasonCode,
          summary: unavailableNotice.message,
          durationMs: 0,
        }),
      );
      continue;
    }
    const report = await runGateSafely(gateId, policy, input);
    reports.push(report);
    if (report.status === "failed" && failedGateId === null) {
      failedGateId = gateId;
    }
  }

  const aggregation = aggregateVerificationDecision(policy, reports);
  const limitations = [
    ...new Set([
      ...VERIFICATION_LIMITATIONS,
      ...policyLimitations,
      ...aggregation.optionalCaveats,
      ...(input.additionalLimitations ?? []),
    ]),
  ];

  return {
    schemaVersion: "1.0",
    decision: aggregation.decision,
    decisionReason: aggregation.reason,
    policy,
    gates: reports,
    summary: summarizeGateStatuses(reports),
    actionableFeedback: buildActionableFeedback(reports),
    limitations,
  };
}
