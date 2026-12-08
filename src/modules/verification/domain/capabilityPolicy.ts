import type {
  CapabilityEntry,
  CapabilityId,
  CapabilityStatus,
  LanguageCapabilityMatrix,
  RuntimeToolchainAvailability,
  ToolchainProbeItem,
} from "../../../languages/contracts/public.js";
import type {
  GatePolicyRule,
  VerificationGateId,
  VerificationPolicy,
} from "./verificationTypes.js";

export interface ResolvePolicyOptions {
  readonly mode: "refactor" | "lock_behavior";
  readonly requireFullToolchain?: boolean;
}

export interface PolicyDegradationNotice {
  readonly gateId: VerificationGateId;
  readonly capability: CapabilityStatus;
  readonly reasonCode: "TOOL_NOT_AVAILABLE" | "UNSUPPORTED_BY_LANGUAGE" | "PARTIAL_CAPABILITY";
  readonly message: string;
}

export interface EffectiveVerificationPolicyResult {
  readonly effectivePolicy: VerificationPolicy;
  readonly degradations: readonly PolicyDegradationNotice[];
  readonly limitations: readonly string[];
}

const GATE_CAPABILITY_MAP: Readonly<Record<VerificationGateId, CapabilityId>> = {
  typecheck: "gate_typecheck",
  public_api: "gate_public_api",
  architecture_fitness: "gate_architecture_fitness",
  external_checks: "gate_external_checks",
  project_tests: "gate_project_tests",
};

const ALL_GATE_IDS: readonly VerificationGateId[] = [
  "typecheck",
  "public_api",
  "architecture_fitness",
  "external_checks",
  "project_tests",
];

function getProbeForGate(
  gateId: VerificationGateId,
  runtimeAvailability: RuntimeToolchainAvailability,
): ToolchainProbeItem | null {
  if (gateId === "typecheck") {
    return runtimeAvailability.typecheck;
  }
  if (gateId === "project_tests") {
    return runtimeAvailability.projectTests;
  }
  return null;
}

function resolveUnavailableOrUnsupportedRule(params: {
  readonly gateId: VerificationGateId;
  readonly baseRequired: boolean;
  readonly entry: CapabilityEntry;
  readonly reasonCode: "TOOL_NOT_AVAILABLE" | "UNSUPPORTED_BY_LANGUAGE";
  readonly detail: string;
  readonly options: ResolvePolicyOptions;
  readonly degradations: PolicyDegradationNotice[];
  readonly limitations: string[];
}): GatePolicyRule {
  const isLockedTestGate =
    params.options.mode === "lock_behavior" && params.gateId === "project_tests";
  const strictFailClosed = isLockedTestGate || params.options.requireFullToolchain === true;
  const effectiveRequired = params.baseRequired && strictFailClosed;

  const message = !params.baseRequired
    ? `Gate '${params.gateId}' (${params.entry.status}) remains optional (${params.reasonCode}): ${params.detail}`
    : effectiveRequired
      ? `Gate '${params.gateId}' (${params.entry.status}) remains required and will fail closed (${params.reasonCode}): ${params.detail}`
      : `Gate '${params.gateId}' (${params.entry.status}) degraded from required to optional (${params.reasonCode}): ${params.detail}`;

  params.degradations.push({
    gateId: params.gateId,
    capability: params.entry.status,
    reasonCode: params.reasonCode,
    message,
  });
  params.limitations.push(message);

  return { enabled: true, required: effectiveRequired };
}

function evaluateSingleGateRule(params: {
  readonly gateId: VerificationGateId;
  readonly baseRule: GatePolicyRule;
  readonly entry: CapabilityEntry;
  readonly runtimeAvailability: RuntimeToolchainAvailability;
  readonly options: ResolvePolicyOptions;
  readonly degradations: PolicyDegradationNotice[];
  readonly limitations: string[];
}): GatePolicyRule {
  const isLockedTestGate =
    params.options.mode === "lock_behavior" && params.gateId === "project_tests";

  if (!params.baseRule.enabled && !isLockedTestGate) {
    return { enabled: false, required: false };
  }

  const effectiveBase: GatePolicyRule = isLockedTestGate
    ? { enabled: true, required: true }
    : params.baseRule;

  if (params.entry.status === "supported") {
    if (params.entry.notes !== undefined && params.entry.notes.trim().length > 0) {
      params.limitations.push(params.entry.notes);
    }
    return effectiveBase;
  }

  if (params.entry.status === "partial") {
    const note =
      params.entry.notes ??
      `Gate '${params.gateId}' has partial coverage for this language; results provide bounded static evidence.`;
    params.degradations.push({
      gateId: params.gateId,
      capability: "partial",
      reasonCode: "PARTIAL_CAPABILITY",
      message: note,
    });
    params.limitations.push(note);
    return effectiveBase;
  }

  if (params.entry.status === "requires_toolchain") {
    const probe = getProbeForGate(params.gateId, params.runtimeAvailability);
    if (probe === null || probe.available) {
      return effectiveBase;
    }
    return resolveUnavailableOrUnsupportedRule({
      gateId: params.gateId,
      baseRequired: effectiveBase.required,
      entry: params.entry,
      reasonCode: "TOOL_NOT_AVAILABLE",
      detail: probe.detail,
      options: params.options,
      degradations: params.degradations,
      limitations: params.limitations,
    });
  }

  const unsupportedDetail =
    params.entry.notes ?? `Gate '${params.gateId}' is unsupported for this language.`;
  return resolveUnavailableOrUnsupportedRule({
    gateId: params.gateId,
    baseRequired: effectiveBase.required,
    entry: params.entry,
    reasonCode: "UNSUPPORTED_BY_LANGUAGE",
    detail: unsupportedDetail,
    options: params.options,
    degradations: params.degradations,
    limitations: params.limitations,
  });
}

export function resolveEffectiveVerificationPolicy(
  basePolicy: VerificationPolicy,
  capabilityMatrix: LanguageCapabilityMatrix,
  runtimeAvailability: RuntimeToolchainAvailability,
  options: ResolvePolicyOptions,
): EffectiveVerificationPolicyResult {
  const degradations: PolicyDegradationNotice[] = [];
  const limitations: string[] = [];
  const resolvedGates: Record<VerificationGateId, GatePolicyRule> = {
    typecheck: basePolicy.gates.typecheck,
    public_api: basePolicy.gates.public_api,
    architecture_fitness: basePolicy.gates.architecture_fitness,
    external_checks: basePolicy.gates.external_checks,
    project_tests: basePolicy.gates.project_tests,
  };

  for (const gateId of ALL_GATE_IDS) {
    const capabilityId = GATE_CAPABILITY_MAP[gateId];
    resolvedGates[gateId] = evaluateSingleGateRule({
      gateId,
      baseRule: basePolicy.gates[gateId],
      entry: capabilityMatrix.capabilities[capabilityId],
      runtimeAvailability,
      options,
      degradations,
      limitations,
    });
  }

  return {
    effectivePolicy: {
      ...basePolicy,
      gates: resolvedGates,
    },
    degradations,
    limitations,
  };
}
