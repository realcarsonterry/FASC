import { buildActionableFeedback } from "./domain/actionableFeedback.js";
import { aggregateVerificationDecision, getRequiredEnabledGates } from "./domain/aggregateDecision.js";
import { resolveEffectiveVerificationPolicy } from "./domain/capabilityPolicy.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  VERIFICATION_LIMITATIONS,
} from "./domain/verificationTypes.js";
import type {
  GateStatus,
  VerificationGateId,
  VerificationGateReport,
  VerificationPolicy,
  VerificationReport,
} from "./domain/verificationTypes.js";
import { runGateSafely } from "./gateDispatcher.js";
import type { RunVerificationPipelineInput } from "./gateDispatcher.js";
import { buildSyntheticGateReport } from "./gateFallbacks.js";

export type { RunVerificationPipelineInput } from "./gateDispatcher.js";

import { ALL_GATE_IDS } from "./domain/verificationGates.js";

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
    if (
      notice.reasonCode === "TOOL_NOT_AVAILABLE" ||
      notice.reasonCode === "UNSUPPORTED_BY_LANGUAGE"
    ) {
      skipNotices.set(notice.gateId, { reasonCode: notice.reasonCode, message: notice.message });
    }
  }
  return { policy: resolved.effectivePolicy, skipNotices, policyLimitations: resolved.limitations };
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

function collectGateDetailLimitations(gates: readonly VerificationGateReport[]): readonly string[] {
  const items: string[] = [];
  for (const gate of gates) {
    if (gate.details.kind === "external_checks") {
      items.push(...gate.details.limitations);
    } else if (gate.details.kind === "project_tests" && gate.details.provenance !== undefined) {
      items.push(...gate.details.provenance.limitations);
    }
  }
  return items;
}

function extractReportProvenance(gates: readonly VerificationGateReport[]) {
  for (const gate of gates) {
    if (gate.details.kind === "project_tests" && gate.details.provenance !== undefined) {
      return gate.details.provenance;
    }
  }
  return undefined;
}

function requireTestCounts(input: RunVerificationPipelineInput, policy: VerificationPolicy): VerificationPolicy {
  const options = input.policyResolutionOptions;
  const required = options?.requireFullToolchain === true || options?.mode === "lock_behavior"
    || policy.architectureFitness.mode === "lock_behavior"
    || policy.publicApi.applicationAlternativeVerification === "project_tests";
  return required ? { ...policy, projectTests: { ...policy.projectTests, requireTestEvidence: true } } : policy;
}

function describePolicy(input: RunVerificationPipelineInput, effectivelyRequired: readonly VerificationGateId[]) {
  const originallyRequired = getRequiredEnabledGates(input.policy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY);
  const degradedGates = originallyRequired.filter(id => !effectivelyRequired.includes(id));
  return {
    originallyRequired, effectivelyRequired, degradedGates, degraded: degradedGates.length > 0,
    requireFullToolchain: input.policyResolutionOptions?.requireFullToolchain === true,
  };
}

export async function runVerificationPipeline(
  input: RunVerificationPipelineInput,
): Promise<VerificationReport> {
  const { policy: effective, skipNotices, policyLimitations } = resolvePipelinePolicy(input);
  const policy = requireTestCounts(input, effective);
  const reports: VerificationGateReport[] = [];
  let failedGateId: VerificationGateId | null = null;

  for (const gateId of ALL_GATE_IDS) {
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
  const gateDetailLimitations = collectGateDetailLimitations(reports);
  const limitations = [
    ...new Set([
      ...VERIFICATION_LIMITATIONS,
      ...policyLimitations,
      ...gateDetailLimitations,
      ...aggregation.optionalCaveats,
      ...(input.additionalLimitations ?? []),
    ]),
  ];

  const provenance = extractReportProvenance(reports);
  return {
    schemaVersion: "1.0",
    policyDisclosure: describePolicy(input, aggregation.requiredGates),
    decision: aggregation.decision,
    decisionReason: aggregation.reason,
    policy,
    gates: reports,
    summary: summarizeGateStatuses(reports),
    actionableFeedback: buildActionableFeedback(reports),
    limitations,
    ...(provenance !== undefined ? { provenance } : {}),
  };
}
