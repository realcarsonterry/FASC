import type {
  ApiScopeRequest,
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import { API_SCOPE_CALLABLE_HINT } from "../../languages/contracts/public.js";
import {
  isExecutableConfigAuthorized,
  isLocalToolchainAuthorized,
  isValidExecutionAuthorization,
} from "../../modules/verification/public.js";
import type {
  ExecutionAuthorization,
  VerificationPolicy,
} from "../../modules/verification/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  DependencyPreflightSummary,
  GateExplanationItem,
  GatePlanNecessity,
  StaticTestClassificationSummary,
  ToolchainPreflightSummary,
} from "./verificationPreflightTypes.js";

export interface PublicApiStaticCheckOutcome {
  readonly status: "ready" | "blocked" | "unavailable";
  readonly code?: string;
  readonly scopeMode?: string;
  readonly entryCount?: number;
  readonly uncoveredCount?: number;
  readonly detail: string;
}

function necessityForRule(rule: { readonly enabled: boolean; readonly required: boolean }): GatePlanNecessity {
  if (!rule.enabled) {
    return "skipped";
  }
  return rule.required ? "required" : "optional";
}

function makeGateItem(
  gateId: GateExplanationItem["gateId"],
  necessity: GatePlanNecessity,
  readiness: GateExplanationItem["readiness"],
  wouldBlockWrite: boolean,
  fields: {
    readonly detectionBasis: readonly string[];
    readonly missingItems?: readonly string[];
    readonly authorizationGaps?: readonly string[];
    readonly unverifiableItems?: readonly string[];
    readonly suggestedParams?: readonly string[];
  },
): GateExplanationItem {
  return {
    gateId,
    necessity,
    readiness,
    wouldBlockWrite,
    detectionBasis: fields.detectionBasis,
    missingItems: fields.missingItems ?? [],
    authorizationGaps: fields.authorizationGaps ?? [],
    unverifiableItems: fields.unverifiableItems ?? [],
    suggestedParams: fields.suggestedParams ?? [],
  };
}

function evaluateTypecheckCaveats(params: {
  readonly capabilities: LanguageCapabilityMatrix | null;
  readonly toolchain: ToolchainPreflightSummary;
  readonly dependency: DependencyPreflightSummary;
  readonly localAuthorized: boolean;
}) {
  const missingItems: string[] = [];
  const unverifiableItems: string[] = [];
  const suggestedParams: string[] = [];
  if (params.toolchain.localToolchainDetected && !params.localAuthorized) {
    suggestedParams.push("--allow-local-toolchain --typecheck-engine local");
    unverifiableItems.push(
      `Local compiler (${params.toolchain.localToolchainVersion ?? "unknown"}) was detected but not executed in Tier 0 preflight; default builtin checker will run unless local execution is explicitly authorized.`,
    );
  }
  if (!params.dependency.available) {
    missingItems.push(params.dependency.errorMessage ?? "Worktree dependency resolution unavailable.");
    suggestedParams.push("--dependency-strategy node-path-readonly");
  }
  if (params.capabilities?.typecheckSource === "external_toolchain") {
    unverifiableItems.push(
      "External typecheck toolchain availability is not executed during Tier 0 preflight.",
    );
  }
  return { missingItems, unverifiableItems, suggestedParams };
}

export function buildTypecheckGatePlan(params: {
  readonly policy: VerificationPolicy;
  readonly capabilities: LanguageCapabilityMatrix | null;
  readonly toolchain: ToolchainPreflightSummary;
  readonly dependency: DependencyPreflightSummary;
  readonly authorization?: ExecutionAuthorization;
}): GateExplanationItem {
  const necessity = necessityForRule(params.policy.gates.typecheck);
  const basis = [
    `capability=${params.capabilities?.capabilities.gate_typecheck.status ?? "unknown"}`,
    `source=${params.toolchain.defaultSource}`,
    `dependency_strategy=${params.dependency.strategyKind} (static=${params.dependency.capabilities.staticResolution.status})`,
    params.toolchain.detail,
  ];
  if (necessity === "skipped") {
    return makeGateItem("typecheck", necessity, "skipped", false, { detectionBasis: basis });
  }

  const localAuthorized = isLocalToolchainAuthorized(params.authorization);
  if (params.toolchain.requestedEngine === "local" && !localAuthorized) {
    return makeGateItem("typecheck", necessity, "needs_authorization", necessity === "required", {
      detectionBasis: basis,
      authorizationGaps: [
        "Scope 'local_toolchain_execution' is required to execute the project's local compiler (project_test_execution does not grant it).",
      ],
      suggestedParams: ["--allow-local-toolchain --typecheck-engine local"],
    });
  }
  if (params.toolchain.requestedEngine === "local" && !params.toolchain.localToolchainDetected) {
    return makeGateItem("typecheck", necessity, "blocked", necessity === "required", {
      detectionBasis: basis,
      missingItems: ["Local compiler binary (node_modules/typescript/bin/tsc) was not detected."],
      suggestedParams: ["--typecheck-engine builtin"],
    });
  }

  const caveats = evaluateTypecheckCaveats({ ...params, localAuthorized });
  const blocked = !params.dependency.available && necessity === "required";
  return makeGateItem("typecheck", necessity, blocked ? "blocked" : "ready", blocked, {
    detectionBasis: basis,
    ...caveats,
  });
}

export function buildPublicApiGatePlan(params: {
  readonly policy: VerificationPolicy;
  readonly publicApiCheck: PublicApiStaticCheckOutcome;
  readonly requestedScope?: ApiScopeRequest;
  readonly requestedEntryFiles?: readonly WorkspacePath[];
}): GateExplanationItem {
  const necessity = necessityForRule(params.policy.gates.public_api);
  const scopeLabel =
    params.publicApiCheck.scopeMode ??
    params.requestedScope?.mode ??
    (params.requestedEntryFiles !== undefined ? "explicit-entries" : "auto");
  const basis = [`scope_mode=${scopeLabel}`, params.publicApiCheck.detail];
  const missingItems: string[] = [];
  const unverifiableItems: string[] = [];
  const suggestedParams: string[] = [];

  if (necessity === "skipped") {
    return {
      gateId: "public_api",
      necessity,
      readiness: "skipped",
      wouldBlockWrite: false,
      detectionBasis: basis,
      missingItems,
      authorizationGaps: [],
      unverifiableItems,
      suggestedParams,
    };
  }

  if (params.publicApiCheck.status === "blocked") {
    missingItems.push(
      `[${params.publicApiCheck.code ?? "PUBLIC_API_UNAVAILABLE"}] ${params.publicApiCheck.detail}`,
    );
    suggestedParams.push(API_SCOPE_CALLABLE_HINT);
    return {
      gateId: "public_api",
      necessity,
      readiness: "blocked",
      wouldBlockWrite: necessity === "required",
      detectionBasis: basis,
      missingItems,
      authorizationGaps: [],
      unverifiableItems,
      suggestedParams,
    };
  }

  if ((params.publicApiCheck.uncoveredCount ?? 0) > 0) {
    unverifiableItems.push(
      `${String(params.publicApiCheck.uncoveredCount)} workspace export(s) fall outside the current '${scopeLabel}' scope and are disclosed rather than protected.`,
    );
    suggestedParams.push("--public-api-mode all-exports");
  }

  return {
    gateId: "public_api",
    necessity,
    readiness: params.publicApiCheck.status === "ready" ? "ready" : "blocked",
    wouldBlockWrite: params.publicApiCheck.status !== "ready" && necessity === "required",
    detectionBasis: basis,
    missingItems,
    authorizationGaps: [],
    unverifiableItems,
    suggestedParams,
  };
}

export function buildArchitectureFitnessGatePlan(params: {
  readonly policy: VerificationPolicy;
  readonly capabilities: LanguageCapabilityMatrix | null;
}): GateExplanationItem {
  const necessity = necessityForRule(params.policy.gates.architecture_fitness);
  return {
    gateId: "architecture_fitness",
    necessity,
    readiness: necessity === "skipped" ? "skipped" : "ready",
    wouldBlockWrite: false,
    detectionBasis: [
      `capability=${params.capabilities?.capabilities.gate_architecture_fitness.status ?? "supported"}`,
      "Tier 0 static AST cycle, complexity, and anti-cheat escape-hatch verification.",
    ],
    missingItems: [],
    authorizationGaps: [],
    unverifiableItems: [
      "Static AST fitness checks cannot detect runtime-only dynamic reflection or monkey-patching.",
    ],
    suggestedParams: [],
  };
}

export function buildExternalChecksGatePlan(params: {
  readonly policy: VerificationPolicy;
  readonly capabilities: LanguageCapabilityMatrix | null;
  readonly authorization?: ExecutionAuthorization;
}): GateExplanationItem {
  const necessity = necessityForRule(params.policy.gates.external_checks);
  const authGranted =
    isExecutableConfigAuthorized(params.authorization, "depcruise") &&
    isExecutableConfigAuthorized(params.authorization, "eslint");
  const authGaps = authGranted
    ? []
    : [
        "Tools loading executable repository configs (e.g. eslint.config.*, .eslintrc.*, .dependency-cruiser.cjs) require scope 'executable_config_execution'.",
      ];
  return {
    gateId: "external_checks",
    necessity,
    readiness: necessity === "skipped" ? "skipped" : "ready",
    wouldBlockWrite: false,
    detectionBasis: [
      `capability=${params.capabilities?.capabilities.gate_external_checks.status ?? "requires_toolchain"}`,
      "Optional Tier 1 external lint/security/architecture checks (not executed during Tier 0 preflight).",
    ],
    missingItems: [],
    authorizationGaps: authGaps,
    unverifiableItems: [
      "External checker binary availability and executable config presence are not executed during Tier 0 preflight.",
    ],
    suggestedParams: [],
  };
}

export function buildProjectTestsGatePlan(params: {
  readonly policy: VerificationPolicy;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly testClassification: StaticTestClassificationSummary;
  readonly dependency: DependencyPreflightSummary;
  readonly authorization?: ExecutionAuthorization;
}): GateExplanationItem {
  const necessity = necessityForRule(params.policy.gates.project_tests);
  const basis = [
    `ecosystem=${params.projectUnit.ecosystem}`,
    `manifest_status=${params.testClassification.status}`,
    ...(params.testClassification.runnerHint !== null
      ? [`runner=${params.testClassification.runnerHint}`]
      : []),
    `runtime_dependency=${params.dependency.capabilities.runtimeResolution.status}`,
  ];
  if (necessity === "skipped") {
    return makeGateItem("project_tests", necessity, "skipped", false, { detectionBasis: basis });
  }
  if (params.testClassification.status === "static_manifest_invalid") {
    return makeGateItem("project_tests", necessity, "blocked", necessity === "required", {
      detectionBasis: basis,
      missingItems: [params.testClassification.note],
    });
  }
  if (params.testClassification.status === "none") {
    return makeGateItem("project_tests", necessity, "blocked", necessity === "required", {
      detectionBasis: basis,
      missingItems: [params.testClassification.note],
      unverifiableItems: [
        "No project test suite is available to provide runtime behavioral evidence.",
      ],
    });
  }

  const authorized = isValidExecutionAuthorization(params.authorization);
  const authorizationGaps = authorized
    ? []
    : [
        "Scope 'project_test_execution' is required before executing project tests (--allow-exec / allowProjectTestExecution: true).",
      ];
  const suggestedParams = authorized ? [] : ["--allow-exec"];
  const unverifiableItems = [
    "Static inspection cannot determine whether the test command is self-contained or calls external/managed services or network; explicitly choose test target type rather than assuming.",
  ];
  if (
    params.projectUnit.ecosystem === "node" &&
    params.dependency.capabilities.runtimeResolution.status !== "available"
  ) {
    unverifiableItems.push(params.dependency.capabilities.runtimeResolution.detail);
    suggestedParams.push(
      "--dependency-strategy explicit-install --package-manager npm --allow-install",
    );
  }
  return makeGateItem(
    "project_tests",
    necessity,
    authorized ? "needs_selection" : "needs_authorization",
    !authorized && necessity === "required",
    { detectionBasis: basis, authorizationGaps, unverifiableItems, suggestedParams },
  );
}
