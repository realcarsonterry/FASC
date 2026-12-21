import { evaluateApplicationAlternativeVerification } from "./testTargetPolicy.js";
import type {
  DecisionAggregationResult,
  ExecutionAuthorization,
  VerificationDecision,
  VerificationGateId,
  VerificationGateReport,
  VerificationPolicy,
} from "./verificationTypes.js";

const ALL_GATE_IDS: readonly VerificationGateId[] = [
  "typecheck",
  "public_api",
  "architecture_fitness",
  "external_checks",
  "project_tests",
];

function collectAuthorizationScopes(
  authorization: ExecutionAuthorization | undefined,
): readonly string[] {
  if (
    authorization === undefined ||
    authorization.granted !== true ||
    authorization.grantedBy.trim().length === 0
  ) {
    return [];
  }
  return authorization.additionalScopes !== undefined
    ? [authorization.scope, ...authorization.additionalScopes]
    : [authorization.scope];
}

export function isValidExecutionAuthorization(
  authorization: ExecutionAuthorization | undefined,
): authorization is ExecutionAuthorization {
  const scopes = collectAuthorizationScopes(authorization);
  return scopes.some(
    (scope) => scope === "project_test_execution" || scope === "project_test_and_executable_config",
  );
}

export function isLocalToolchainAuthorized(
  authorization: ExecutionAuthorization | undefined,
): boolean {
  const scopes = collectAuthorizationScopes(authorization);
  return scopes.includes("local_toolchain_execution");
}

export function isCandidateBuildAuthorized(
  authorization: ExecutionAuthorization | undefined,
): boolean {
  const scopes = collectAuthorizationScopes(authorization);
  return scopes.includes("candidate_build_execution");
}

export function isManagedServiceAuthorized(
  authorization: ExecutionAuthorization | undefined,
): boolean {
  const scopes = collectAuthorizationScopes(authorization);
  return scopes.includes("managed_service_execution");
}

export function isDependencyInstallAuthorized(
  authorization: ExecutionAuthorization | undefined,
): boolean {
  const scopes = collectAuthorizationScopes(authorization);
  return scopes.includes("worktree_dependency_install");
}

export function isExecutableConfigAuthorized(
  authorization: ExecutionAuthorization | undefined,
  toolId: string,
): boolean {
  const scopes = collectAuthorizationScopes(authorization);
  if (
    !scopes.some(
      (scope) =>
        scope === "executable_config_execution" || scope === "project_test_and_executable_config",
    )
  ) {
    return false;
  }
  const normalizedToolId = toolId.trim();
  if (normalizedToolId.length === 0) {
    return false;
  }
  if (authorization?.allowedExecutableConfigTools === undefined) {
    return true;
  }
  return authorization.allowedExecutableConfigTools.some(
    (allowedTool) => allowedTool.trim() === normalizedToolId,
  );
}

function getRequiredEnabledGates(policy: VerificationPolicy): readonly VerificationGateId[] {
  return ALL_GATE_IDS.filter(
    (gateId) => policy.gates[gateId].enabled && policy.gates[gateId].required,
  );
}

function collectOptionalCaveats(
  policy: VerificationPolicy,
  reportMap: ReadonlyMap<VerificationGateId, VerificationGateReport>,
): readonly string[] {
  const caveats: string[] = [];
  for (const gateId of ALL_GATE_IDS) {
    const rule = policy.gates[gateId];
    if (!rule.enabled || rule.required) {
      continue;
    }
    const report = reportMap.get(gateId);
    if (report === undefined) {
      caveats.push(`Optional gate '${gateId}' did not execute.`);
    } else if (report.status !== "passed") {
      caveats.push(
        `Optional gate '${gateId}' ended with '${report.status}' (${report.reasonCode}): ${report.summary}`,
      );
    }
  }
  return caveats;
}

function indexGateReports(
  gateReports: readonly VerificationGateReport[],
): Map<VerificationGateId, VerificationGateReport> {
  const map = new Map<VerificationGateId, VerificationGateReport>();
  for (const report of gateReports) {
    map.set(report.gateId, report);
  }
  return map;
}

function buildDecisionOutcome(params: {
  readonly requiredGates: readonly VerificationGateId[];
  readonly blockingGates: readonly VerificationGateId[];
  readonly approvalPendingGates: readonly VerificationGateId[];
  readonly inconclusiveOrMissingGates: readonly VerificationGateId[];
}): { readonly decision: VerificationDecision; readonly reason: string } {
  if (params.blockingGates.length > 0) {
    return {
      decision: "blocked",
      reason: `Verification blocked by failed gate(s): ${params.blockingGates.join(", ")}.`,
    };
  }
  if (params.approvalPendingGates.length > 0) {
    return {
      decision: "requires_human_approval",
      reason: `Human execution approval is required for gate(s): ${params.approvalPendingGates.join(", ")}.`,
    };
  }
  if (params.requiredGates.length === 0) {
    return {
      decision: "inconclusive",
      reason: "Verification policy defines zero enabled required gates; cannot certify safe_to_commit.",
    };
  }
  if (params.inconclusiveOrMissingGates.length > 0) {
    return {
      decision: "inconclusive",
      reason: `Required gate(s) did not produce a passing verdict: ${params.inconclusiveOrMissingGates.join(", ")}.`,
    };
  }
  return {
    decision: "safe_to_commit",
    reason: `All required verification gate(s) executed and passed: ${params.requiredGates.join(", ")}.`,
  };
}

export function aggregateVerificationDecision(
  policy: VerificationPolicy,
  gateReports: readonly VerificationGateReport[],
): DecisionAggregationResult {
  const reportMap = indexGateReports(gateReports);
  const requiredGates = getRequiredEnabledGates(policy);
  const blockingGates: VerificationGateId[] = [];
  const approvalPendingGates: VerificationGateId[] = [];
  const inconclusiveOrMissingGates: VerificationGateId[] = [];

  for (const report of gateReports) {
    if (report.status === "failed") {
      blockingGates.push(report.gateId);
    }
  }

  const alternativeCaveats: string[] = [];

  for (const gateId of requiredGates) {
    const report = reportMap.get(gateId);
    if (report === undefined) {
      inconclusiveOrMissingGates.push(gateId);
      continue;
    }
    if (report.status === "needs_approval") {
      approvalPendingGates.push(gateId);
    } else if (
      gateId === "public_api" &&
      report.status === "skipped" &&
      report.reasonCode === "PUBLIC_API_APPLICATION_MODE"
    ) {
      const alt = evaluateApplicationAlternativeVerification(policy, reportMap);
      if (alt.satisfied && alt.caveat !== null) {
        alternativeCaveats.push(alt.caveat);
      } else {
        inconclusiveOrMissingGates.push(gateId);
      }
    } else if (report.status === "skipped" || report.status === "inconclusive") {
      inconclusiveOrMissingGates.push(gateId);
    }
  }

  const outcome = buildDecisionOutcome({
    requiredGates,
    blockingGates,
    approvalPendingGates,
    inconclusiveOrMissingGates,
  });

  return {
    decision: outcome.decision,
    reason: outcome.reason,
    requiredGates,
    blockingGates,
    approvalPendingGates,
    inconclusiveOrMissingGates,
    optionalCaveats: [...collectOptionalCaveats(policy, reportMap), ...alternativeCaveats],
  };
}
