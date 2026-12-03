import { buildActionableFeedback } from "./domain/actionableFeedback.js";
import { aggregateVerificationDecision } from "./domain/aggregateDecision.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  VERIFICATION_LIMITATIONS,
} from "./domain/verificationTypes.js";
import type {
  ExecutionAuthorization,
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
  readonly policy?: VerificationPolicy;
  readonly authorization?: ExecutionAuthorization;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly typeDiagnosticsProvider?: TypeDiagnosticsProviderPort;
  readonly publicApiProvider?: PublicApiProviderPort;
  readonly architectureFitnessProvider?: ArchitectureFitnessProviderPort;
  readonly processRunner?: ProcessRunnerPort;
  readonly additionalLimitations?: readonly string[];
}

async function executeSingleGate(
  gateId: VerificationGateId,
  policy: VerificationPolicy,
  input: RunVerificationPipelineInput,
): Promise<VerificationGateReport> {
  if (gateId === "typecheck") {
    if (input.typeDiagnosticsProvider === undefined) {
      return buildSyntheticGateReport({
        gateId,
        status: "inconclusive",
        reasonCode: "DIAGNOSTICS_UNAVAILABLE",
        summary: "TypeCheckGate is enabled but no TypeDiagnosticsProviderPort was provided.",
        durationMs: 0,
      });
    }
    return runTypeCheckGate({
      provider: input.typeDiagnosticsProvider,
      policy: policy.typecheck,
    });
  }

  if (gateId === "public_api") {
    if (input.publicApiProvider === undefined) {
      return buildSyntheticGateReport({
        gateId,
        status: "inconclusive",
        reasonCode: "PUBLIC_API_UNAVAILABLE",
        summary: "PublicApiGate is enabled but no PublicApiProviderPort was provided.",
        durationMs: 0,
      });
    }
    return runPublicApiGate({
      provider: input.publicApiProvider,
      policy: policy.publicApi,
    });
  }

  if (gateId === "architecture_fitness") {
    if (input.architectureFitnessProvider === undefined) {
      return buildSyntheticGateReport({
        gateId,
        status: "inconclusive",
        reasonCode: "ARCHITECTURE_FITNESS_UNAVAILABLE",
        summary:
          "ArchitectureFitnessGate is enabled but no ArchitectureFitnessProviderPort was provided.",
        durationMs: 0,
      });
    }
    return runArchitectureFitnessGate({
      provider: input.architectureFitnessProvider,
      policy: policy.architectureFitness,
    });
  }

  return runProjectTestGate({
    workspacePath: input.workspacePath,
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
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let needsApproval = 0;
  let inconclusive = 0;

  for (const gate of gates) {
    switch (gate.status) {
      case "passed":
        passed += 1;
        break;
      case "failed":
        failed += 1;
        break;
      case "skipped":
        skipped += 1;
        break;
      case "needs_approval":
        needsApproval += 1;
        break;
      case "inconclusive":
        inconclusive += 1;
        break;
    }
  }

  return {
    totalGates: gates.length,
    passed,
    failed,
    skipped,
    needsApproval,
    inconclusive,
  };
}

export async function runVerificationPipeline(
  input: RunVerificationPipelineInput,
): Promise<VerificationReport> {
  const policy = input.policy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY;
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
