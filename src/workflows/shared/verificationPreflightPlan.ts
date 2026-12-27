import type {
  ApiScopeRequest,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import type { WorktreeDependencyStrategy } from "../../modules/sandbox/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY, getRequiredEnabledGates } from "../../modules/verification/public.js";
import type {
  ExecutionAuthorization,
  VerificationPolicy,
} from "../../modules/verification/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { TypecheckEnginePreference } from "./typecheckSourceSelector.js";
import {
  buildArchitectureFitnessGatePlan,
  buildExternalChecksGatePlan,
  buildProjectTestsGatePlan,
  buildPublicApiGatePlan,
  buildTypecheckGatePlan,
} from "./verificationPreflightGates.js";
import {
  inspectDependencyPreflight,
  inspectPublicApiStaticScope,
  inspectToolchainPreflight,
} from "./verificationPreflightProbes.js";
import type { PreflightPlanPorts } from "./verificationPreflightProbes.js";
import type {
  DependencyPreflightSummary,
  GateExplanationItem,
  PreflightBlockerItem,
  ProjectVerificationPreflightPlan,
  StaticTestClassificationSummary,
  VerificationPreflightPlanReport,
} from "./verificationPreflightTypes.js";

export { inspectDependencyPreflight } from "./verificationPreflightProbes.js";
export type { PreflightPlanPorts } from "./verificationPreflightProbes.js";
export type {
  DependencyPreflightSummary,
  GateExplanationItem,
  GatePlanNecessity,
  GatePlanReadiness,
  PreflightBlockerItem,
  ProjectVerificationPreflightPlan,
  StaticTestClassificationStatus,
  StaticTestClassificationSummary,
  ToolchainPreflightSummary,
  VerificationPreflightPlanReport,
} from "./verificationPreflightTypes.js";

export function evaluateWorkspaceWriteBlockers(
  workspace: WorkspaceDescriptor,
  options?: { readonly expectedRevision?: string; readonly dryRun?: boolean },
): readonly PreflightBlockerItem[] {
  const blockers: PreflightBlockerItem[] = [];
  if (
    options?.expectedRevision !== undefined &&
    workspace.revision.value !== options.expectedRevision
  ) {
    blockers.push({
      code: "REVISION_MISMATCH",
      message: `Workspace revision '${workspace.revision.value}' does not match expected revision '${options.expectedRevision}'.`,
    });
  }
  if (options?.dryRun === true) {
    return blockers;
  }
  if (workspace.revision.kind !== "git") {
    blockers.push({
      code: "GIT_REQUIRED_FOR_TRANSACTION",
      message:
        "Safe write transactions require a Git repository; use --dry-run to preview without Git.",
    });
    return blockers;
  }
  if (workspace.revision.gitScope !== "repo-root") {
    blockers.push({
      code: "SUBDIRECTORY_WORKSPACE_UNSUPPORTED",
      message: "Safe write transactions require the target workspace to be the Git repository root.",
    });
  }
  if (workspace.revision.dirty) {
    blockers.push({
      code: "DIRTY_WORKSPACE",
      message:
        "Workspace has uncommitted changes; commit or clean changes before starting a refactor transaction.",
    });
  }
  return blockers;
}

function collectProjectWriteBlockers(
  workspaceBlockers: readonly PreflightBlockerItem[],
  dependencyPlan: DependencyPreflightSummary,
  gates: readonly GateExplanationItem[],
): readonly PreflightBlockerItem[] {
  const writeBlockers: PreflightBlockerItem[] = [...workspaceBlockers];
  if (!dependencyPlan.available && dependencyPlan.errorCode !== undefined) {
    writeBlockers.push({
      code: dependencyPlan.errorCode,
      message: dependencyPlan.errorMessage ?? "Dependency strategy unavailable.",
    });
  }
  for (const gate of gates) {
    if (gate.wouldBlockWrite) {
      const reason =
        gate.missingItems[0] ??
        gate.authorizationGaps[0] ??
        `Required gate '${gate.gateId}' is not ready (${gate.readiness}).`;
      writeBlockers.push({ code: `PREFLIGHT_${gate.gateId.toUpperCase()}_BLOCKED`, message: reason });
    }
  }
  return writeBlockers;
}

export interface BuildProjectPreflightParams {
  readonly ports: PreflightPlanPorts;
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly policy?: VerificationPolicy;
  readonly dependencyStrategy?: WorktreeDependencyStrategy;
  readonly publicApiScope?: ApiScopeRequest;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly typecheckEngine?: TypecheckEnginePreference;
  readonly authorization?: ExecutionAuthorization;
  readonly workspaceBlockers?: readonly PreflightBlockerItem[];
}

export async function buildProjectVerificationPreflightPlan(
  params: BuildProjectPreflightParams,
): Promise<ProjectVerificationPreflightPlan> {
  const policy = params.policy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY;
  const capabilities = params.ports.getLanguageCapabilities?.(params.projectUnit.language) ?? null;
  const dependencyPlan = await inspectDependencyPreflight(params);
  const toolchainPlan = await inspectToolchainPreflight({ ...params, capabilities });
  const publicApiCheck = await inspectPublicApiStaticScope(params);
  const testClassification: StaticTestClassificationSummary =
    params.ports.inspectStaticTestManifest?.(params.targetPath, params.projectUnit) ?? {
      status: "none",
      runnerHint: null,
      note: "Static test manifest inspection is unavailable.",
    };

  const gates: readonly GateExplanationItem[] = [
    buildTypecheckGatePlan({
      policy,
      capabilities,
      toolchain: toolchainPlan,
      dependency: dependencyPlan,
      ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
    }),
    buildPublicApiGatePlan({
      policy,
      publicApiCheck,
      ...(params.publicApiScope !== undefined ? { requestedScope: params.publicApiScope } : {}),
      ...(params.publicApiEntryFiles !== undefined
        ? { requestedEntryFiles: params.publicApiEntryFiles }
        : {}),
    }),
    buildArchitectureFitnessGatePlan({ policy, capabilities }),
    buildExternalChecksGatePlan({
      policy,
      capabilities,
      ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
    }),
    buildProjectTestsGatePlan({
      policy,
      projectUnit: params.projectUnit,
      testClassification,
      dependency: dependencyPlan,
      ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
    }),
  ];

  const writeBlockers = collectProjectWriteBlockers(
    params.workspaceBlockers ?? [],
    dependencyPlan,
    gates,
  );
  return {
    policyDisclosure: {
      originallyRequired: getRequiredEnabledGates(policy),
      effectivelyRequired: null,
      resolution: "pending_runtime",
    },
    projectId: params.projectUnit.projectId,
    language: params.projectUnit.language,
    rootPath: params.projectUnit.rootPath,
    wouldBlockWrite: writeBlockers.length > 0,
    writeBlockers,
    dependencyPlan,
    toolchainPlan,
    testClassification,
    gates,
    suggestedParams: [...new Set(gates.flatMap((g) => g.suggestedParams))],
    unverifiableItems: [...new Set(gates.flatMap((g) => g.unverifiableItems))],
    limitations: [...new Set(dependencyPlan.limitations)],
  };
}

export async function buildWorkspaceVerificationPreflightPlan(params: {
  readonly ports: PreflightPlanPorts;
  readonly targetPath: string;
  readonly workspace: WorkspaceDescriptor;
  readonly targetProjects: readonly ProjectUnitDescriptor[];
  readonly policy?: VerificationPolicy;
  readonly dependencyStrategy?: WorktreeDependencyStrategy;
  readonly publicApiScope?: ApiScopeRequest;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly typecheckEngine?: TypecheckEnginePreference;
  readonly authorization?: ExecutionAuthorization;
}): Promise<VerificationPreflightPlanReport> {
  const workspaceBlockers = evaluateWorkspaceWriteBlockers(params.workspace);
  const projects: ProjectVerificationPreflightPlan[] = [];
  for (const projectUnit of params.targetProjects) {
    projects.push(
      await buildProjectVerificationPreflightPlan({
        ...params,
        projectUnit,
        workspaceBlockers,
      }),
    );
  }
  return {
    schemaVersion: "1.0",
    tier: "tier0_static",
    wouldBlockWrite: workspaceBlockers.length > 0 || projects.some((p) => p.wouldBlockWrite),
    workspaceBlockers,
    projects,
  };
}
