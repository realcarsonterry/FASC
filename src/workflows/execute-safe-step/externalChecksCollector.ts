import type {
  ExternalCheckProviderPort,
  ExternalDiagnosticRunResult,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import {
  DEFAULT_EXTERNAL_CHECKS_POLICY,
  isExecutableConfigAuthorized,
} from "../../modules/verification/public.js";
import type {
  ExecutionAuthorization,
  ExternalCheckSkippedToolNotice,
  ExternalChecksProviderPort,
  VerificationExternalChecksSnapshot,
} from "../../modules/verification/public.js";
import { ok } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export interface ActiveExternalCheckBinding {
  readonly provider: ExternalCheckProviderPort;
  readonly toolId: string;
  readonly executableConfigAuthorized: boolean;
}

export interface ExternalChecksBaselinePlan {
  readonly activeProviders: readonly ActiveExternalCheckBinding[];
  readonly baseSkippedTools: readonly ExternalCheckSkippedToolNotice[];
  readonly baseWarnings: readonly string[];
  readonly baseLimitations: readonly string[];
  readonly baselineSnapshot: VerificationExternalChecksSnapshot;
}

export interface CollectBaselineExternalChecksInput {
  readonly providers: readonly ExternalCheckProviderPort[];
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly authorization?: ExecutionAuthorization;
  readonly readonlyLookupRoots?: readonly string[];
  readonly timeoutMsPerTool?: number;
  readonly signal?: AbortSignal;
}

export interface CollectCandidateExternalChecksInput {
  readonly plan: ExternalChecksBaselinePlan;
  readonly worktreeRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly readonlyLookupRoots?: readonly string[];
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly timeoutMsPerTool?: number;
  readonly signal?: AbortSignal;
}

export function createEmptyExternalChecksPlan(): ExternalChecksBaselinePlan {
  return {
    activeProviders: [],
    baseSkippedTools: [],
    baseWarnings: [],
    baseLimitations: [],
    baselineSnapshot: { runs: [], skippedTools: [], warnings: [], limitations: [] },
  };
}

function deriveAuthorizedExecutableTools(
  authorization: ExecutionAuthorization | undefined,
): readonly string[] | "all" {
  if (authorization === undefined) return [];
  if (authorization.allowedExecutableConfigTools === undefined) {
    return isExecutableConfigAuthorized(authorization, "__any__") ? "all" : [];
  }
  return authorization.allowedExecutableConfigTools.filter((toolId) =>
    isExecutableConfigAuthorized(authorization, toolId),
  );
}

async function probeAndFilterProviders(input: CollectBaselineExternalChecksInput) {
  const activeProviders: ActiveExternalCheckBinding[] = [];
  const skippedTools: ExternalCheckSkippedToolNotice[] = [];
  const warnings: string[] = [];
  const limitations: string[] = [];
  const authorizedExecutableConfigTools = deriveAuthorizedExecutableTools(input.authorization);

  for (const provider of input.providers) {
    const probe = await provider.probe({
      workspaceRootAbs: input.workspaceRootAbs,
      projectRootAbs: input.workspaceRootAbs,
      projectUnit: input.projectUnit,
      authorizedExecutableConfigTools,
      ...(input.readonlyLookupRoots !== undefined && input.readonlyLookupRoots.length > 0
        ? { readonlyLookupRoots: input.readonlyLookupRoots }
        : {}),
    });

    if (!probe.available) {
      skippedTools.push({
        toolId: probe.toolId,
        category: provider.category,
        trustLevel: probe.trustLevel,
        reasonCode: "TOOL_NOT_AVAILABLE",
        detail: probe.detail,
      });
      continue;
    }

    if (probe.requiresExecutableConfigAuth) {
      if (!isExecutableConfigAuthorized(input.authorization, probe.toolId)) {
        const msg = `EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED: '${probe.toolId}' requires explicit executable_config_execution authorization for '${probe.detectedConfigPath ?? "executable repo config"}'.`;
        skippedTools.push({
          toolId: probe.toolId,
          category: provider.category,
          trustLevel: probe.trustLevel,
          reasonCode: "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED",
          detail: msg,
        });
        warnings.push(msg);
        limitations.push(msg);
        continue;
      }
      activeProviders.push({ provider, toolId: probe.toolId, executableConfigAuthorized: true });
      continue;
    }
    activeProviders.push({ provider, toolId: probe.toolId, executableConfigAuthorized: false });
  }
  return { activeProviders, skippedTools, warnings, limitations };
}

async function runActiveProviders(params: {
  readonly activeProviders: readonly ActiveExternalCheckBinding[];
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly readonlyLookupRoots?: readonly string[];
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly timeoutMsPerTool: number;
  readonly signal?: AbortSignal;
}) {
  const runs: ExternalDiagnosticRunResult[] = [];
  const failedTools: ExternalCheckSkippedToolNotice[] = [];
  const warnings: string[] = [];
  const limitations: string[] = [];

  for (const binding of params.activeProviders) {
    const res = await binding.provider.runCheck({
      workspaceRootAbs: params.workspaceRootAbs,
      projectRootAbs: params.workspaceRootAbs,
      projectUnit: params.projectUnit,
      targetFiles: params.touchedFiles,
      preferredTool: binding.toolId,
      executableConfigAuthorized: binding.executableConfigAuthorized,
      timeoutMs: params.timeoutMsPerTool,
      ...(params.readonlyLookupRoots !== undefined && params.readonlyLookupRoots.length > 0
        ? { readonlyLookupRoots: params.readonlyLookupRoots }
        : {}),
      ...(params.envOverrides !== undefined ? { envOverrides: params.envOverrides } : {}),
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    });

    if (!res.ok) {
      const reasonCode =
        res.error.code === "EXECUTABLE_CONFIG_AUTH_REQUIRED"
          ? "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED"
          : res.error.code === "TOOLCHAIN_UNAVAILABLE"
            ? "TOOL_NOT_AVAILABLE"
            : "EXTERNAL_CHECK_FAILED";
      const msg = `${reasonCode}: external checker '${binding.toolId}' skipped (${res.error.message})`;
      failedTools.push({
        toolId: binding.toolId,
        category: binding.provider.category,
        trustLevel: binding.provider.trustLevel,
        reasonCode,
        detail: msg,
      });
      warnings.push(msg);
      limitations.push(msg);
      continue;
    }
    runs.push(res.value);
  }
  return { runs, failedTools, warnings, limitations };
}

export async function prepareAndCollectBaselineExternalChecks(
  input: CollectBaselineExternalChecksInput,
): Promise<ExternalChecksBaselinePlan> {
  if (input.providers.length === 0) return createEmptyExternalChecksPlan();
  const probed = await probeAndFilterProviders(input);
  if (probed.activeProviders.length === 0) {
    return {
      activeProviders: [],
      baseSkippedTools: probed.skippedTools,
      baseWarnings: probed.warnings,
      baseLimitations: probed.limitations,
      baselineSnapshot: {
        runs: [],
        skippedTools: probed.skippedTools,
        warnings: probed.warnings,
        limitations: probed.limitations,
      },
    };
  }
  const exec = await runActiveProviders({
    activeProviders: probed.activeProviders,
    workspaceRootAbs: input.workspaceRootAbs,
    projectUnit: input.projectUnit,
    touchedFiles: input.touchedFiles,
    timeoutMsPerTool: input.timeoutMsPerTool ?? DEFAULT_EXTERNAL_CHECKS_POLICY.timeoutMsPerTool,
    ...(input.readonlyLookupRoots !== undefined ? { readonlyLookupRoots: input.readonlyLookupRoots } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  return {
    activeProviders: probed.activeProviders,
    baseSkippedTools: probed.skippedTools,
    baseWarnings: probed.warnings,
    baseLimitations: probed.limitations,
    baselineSnapshot: {
      runs: exec.runs,
      skippedTools: [...probed.skippedTools, ...exec.failedTools],
      warnings: [...probed.warnings, ...exec.warnings],
      limitations: [...probed.limitations, ...exec.limitations],
    },
  };
}

export async function collectCandidateExternalChecks(
  input: CollectCandidateExternalChecksInput,
): Promise<VerificationExternalChecksSnapshot> {
  if (input.plan.activeProviders.length === 0) return input.plan.baselineSnapshot;
  const exec = await runActiveProviders({
    activeProviders: input.plan.activeProviders,
    workspaceRootAbs: input.worktreeRootAbs,
    projectUnit: input.projectUnit,
    touchedFiles: input.touchedFiles,
    timeoutMsPerTool: input.timeoutMsPerTool ?? DEFAULT_EXTERNAL_CHECKS_POLICY.timeoutMsPerTool,
    ...(input.readonlyLookupRoots !== undefined ? { readonlyLookupRoots: input.readonlyLookupRoots } : {}),
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  return {
    runs: exec.runs,
    skippedTools: [...input.plan.baseSkippedTools, ...exec.failedTools],
    warnings: [...input.plan.baseWarnings, ...exec.warnings],
    limitations: [...input.plan.baseLimitations, ...exec.limitations],
  };
}

export function createCandidateExternalChecksPort(
  input: Omit<CollectCandidateExternalChecksInput, "plan"> & {
    readonly plan: ExternalChecksBaselinePlan | undefined;
  },
): ExternalChecksProviderPort | undefined {
  const { plan } = input;
  if (plan === undefined) return undefined;
  return {
    collectBaseline: () => ok(plan.baselineSnapshot),
    async collectCandidate() {
      return ok(await collectCandidateExternalChecks({ ...input, plan }));
    },
  };
}
