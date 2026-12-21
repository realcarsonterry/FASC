import type {
  ApiScopeRequest,
  CaptureUnifiedPublicApiInput,
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  VerificationProviderPort,
  WorktreeDependencyCapabilities,
  WorktreeDependencyProviderPort,
} from "../../languages/contracts/public.js";
import type { AnalysisError, PublicApiSnapshot } from "../../modules/analysis/public.js";
import {
  resolveWorktreeDependencyContext,
  validateDependencyStrategy,
} from "../../modules/sandbox/public.js";
import type { WorktreeDependencyStrategy } from "../../modules/sandbox/public.js";
import { isLocalToolchainAuthorized } from "../../modules/verification/public.js";
import type { ExecutionAuthorization } from "../../modules/verification/public.js";
import type { LanguageId } from "../../shared/languageId.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { TypecheckEnginePreference } from "./typecheckSourceSelector.js";
import type { PublicApiStaticCheckOutcome } from "./verificationPreflightGates.js";
import type {
  DependencyPreflightSummary,
  StaticTestClassificationSummary,
  ToolchainPreflightSummary,
} from "./verificationPreflightTypes.js";

export interface PreflightPlanPorts {
  getLanguageCapabilities?(languageId: LanguageId): LanguageCapabilityMatrix | null;
  getVerificationProvider?(languageId: LanguageId): VerificationProviderPort | null;
  getWorktreeDependencyProvider?(languageId: LanguageId): WorktreeDependencyProviderPort | null;
  inspectStaticTestManifest?(
    workspaceRootAbs: string,
    projectUnit: ProjectUnitDescriptor,
  ): StaticTestClassificationSummary;
  openPublicApiCheckSession?(input: {
    readonly targetPath: string;
    readonly projectUnit: ProjectUnitDescriptor;
  }): Promise<
    Result<
      {
        capturePublicApi(
          input?: CaptureUnifiedPublicApiInput,
        ): Promise<Result<PublicApiSnapshot, AnalysisError>>;
        dispose(): Promise<void>;
      },
      AnalysisError
    >
  >;
}

const FALLBACK_UNAVAILABLE_CAPABILITIES: WorktreeDependencyCapabilities = {
  staticResolution: {
    status: "unavailable",
    detail: "Dependency resolution failed before establishing static resolution.",
  },
  runtimeResolution: {
    status: "unavailable",
    detail: "Dependency resolution failed before establishing runtime resolution.",
  },
  isolatedRecovery: {
    status: "requires_authorization",
    detail:
      "Authorize 'explicit-install' with scope 'worktree_dependency_install' if recovery is needed.",
  },
};

function buildUnavailableDependencySummary(
  strategyKind: "none" | "node-path-readonly" | "explicit-install",
  code: string,
  message: string,
): DependencyPreflightSummary {
  return {
    strategyKind,
    available: false,
    capabilities: FALLBACK_UNAVAILABLE_CAPABILITIES,
    lookupSources: [],
    limitations: [message],
    errorCode: code,
    errorMessage: message,
  };
}

async function resolveNonNodeDependencyPreflight(params: {
  readonly provider: WorktreeDependencyProviderPort;
  readonly strategyKind: "none" | "node-path-readonly" | "explicit-install";
  readonly requestedStrategy?: WorktreeDependencyStrategy;
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
}): Promise<DependencyPreflightSummary> {
  const mapped = params.requestedStrategy?.kind === "none" ? "none" : "readonly-fallback";
  const langRes = await params.provider.resolveDependencyContext({
    strategy: mapped,
    canonicalRepoRootAbs: params.targetPath,
    projectUnit: params.projectUnit,
  });
  if (!langRes.ok) {
    return buildUnavailableDependencySummary(
      params.strategyKind,
      langRes.error.code,
      langRes.error.message,
    );
  }
  return {
    strategyKind: params.strategyKind,
    available: true,
    capabilities: langRes.value.capabilities ?? FALLBACK_UNAVAILABLE_CAPABILITIES,
    lookupSources: langRes.value.lookupSources ?? [],
    limitations: langRes.value.limitations,
  };
}

export async function inspectDependencyPreflight(params: {
  readonly ports: PreflightPlanPorts;
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly dependencyStrategy?: WorktreeDependencyStrategy;
}): Promise<DependencyPreflightSummary> {
  const strategy = params.dependencyStrategy ?? { kind: "none" as const };
  const validated = validateDependencyStrategy(strategy, {
    ecosystem: params.projectUnit.ecosystem,
    projectRootPath: params.projectUnit.rootPath,
  });
  if (!validated.ok) {
    return buildUnavailableDependencySummary(
      strategy.kind,
      validated.error.code,
      validated.error.message,
    );
  }

  if (params.projectUnit.ecosystem !== "node") {
    const langProvider =
      params.ports.getWorktreeDependencyProvider?.(params.projectUnit.language) ?? null;
    if (langProvider !== null) {
      return resolveNonNodeDependencyPreflight({
        provider: langProvider,
        strategyKind: validated.value.kind,
        ...(params.dependencyStrategy !== undefined
          ? { requestedStrategy: params.dependencyStrategy }
          : {}),
        targetPath: params.targetPath,
        projectUnit: params.projectUnit,
      });
    }
  }

  const resolved = resolveWorktreeDependencyContext(validated.value, params.targetPath);
  if (!resolved.ok) {
    return buildUnavailableDependencySummary(
      validated.value.kind,
      resolved.error.code,
      resolved.error.message,
    );
  }
  return {
    strategyKind: resolved.value.strategyKind,
    available: true,
    capabilities: resolved.value.capabilities ?? FALLBACK_UNAVAILABLE_CAPABILITIES,
    lookupSources: resolved.value.lookupSources ?? [],
    limitations: resolved.value.limitations,
  };
}

async function probeStaticLocalToolchain(
  ports: PreflightPlanPorts,
  targetPath: string,
  projectUnit: ProjectUnitDescriptor,
) {
  const provider = ports.getVerificationProvider?.(projectUnit.language) ?? null;
  if (provider?.inspectLocalToolchainStatic === undefined) {
    return null;
  }
  return provider.inspectLocalToolchainStatic({ projectRootAbs: targetPath, projectUnit });
}

export async function inspectToolchainPreflight(params: {
  readonly ports: PreflightPlanPorts;
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly capabilities: LanguageCapabilityMatrix | null;
  readonly typecheckEngine?: TypecheckEnginePreference;
  readonly authorization?: ExecutionAuthorization;
}): Promise<ToolchainPreflightSummary> {
  const localAuthorized = isLocalToolchainAuthorized(params.authorization);
  const staticLocal = await probeStaticLocalToolchain(
    params.ports,
    params.targetPath,
    params.projectUnit,
  );
  const detected = staticLocal?.detected === true;
  const version = staticLocal?.version ?? null;
  const requestedEngine = params.typecheckEngine ?? "auto";

  if (params.capabilities?.typecheckSource === "external_toolchain") {
    return {
      defaultSource: "external_toolchain",
      requestedEngine,
      localToolchainDetected: detected,
      localToolchainVersion: version,
      localToolchainAuthorized: localAuthorized,
      detail: `Language '${params.projectUnit.language}' uses external toolchain typecheck (Tier 1, not executed during Tier 0 preflight).`,
    };
  }

  const prefersLocal =
    params.typecheckEngine === "local" || (params.typecheckEngine === undefined && detected);
  return {
    defaultSource: prefersLocal && localAuthorized ? "local_tsc" : "builtin",
    requestedEngine,
    localToolchainDetected: detected,
    localToolchainVersion: version,
    localToolchainAuthorized: localAuthorized,
    detail:
      staticLocal?.detail ??
      "TypeScript diagnostics default to Tier 0 builtin static session (zero subprocesses).",
  };
}

export async function inspectPublicApiStaticScope(params: {
  readonly ports: PreflightPlanPorts;
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly publicApiScope?: ApiScopeRequest;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
}): Promise<PublicApiStaticCheckOutcome> {
  if (params.ports.openPublicApiCheckSession === undefined) {
    return {
      status: "unavailable",
      code: "PUBLIC_API_UNAVAILABLE",
      detail: "Public API static session port is not configured.",
    };
  }
  const opened = await params.ports.openPublicApiCheckSession({
    targetPath: params.targetPath,
    projectUnit: params.projectUnit,
  });
  if (!opened.ok) {
    return { status: "blocked", code: opened.error.code, detail: opened.error.message };
  }
  try {
    const captureInput: CaptureUnifiedPublicApiInput | undefined =
      params.publicApiEntryFiles !== undefined || params.publicApiScope !== undefined
        ? {
            ...(params.publicApiEntryFiles !== undefined
              ? { entryFiles: params.publicApiEntryFiles }
              : {}),
            ...(params.publicApiScope !== undefined ? { scope: params.publicApiScope } : {}),
          }
        : undefined;
    const snap =
      captureInput !== undefined
        ? await opened.value.capturePublicApi(captureInput)
        : await opened.value.capturePublicApi();
    if (!snap.ok) {
      return { status: "blocked", code: snap.error.code, detail: snap.error.message };
    }
    const uncoveredCount = snap.value.coverage.uncoveredExports?.length ?? 0;
    return {
      status: "ready",
      scopeMode: snap.value.scope.mode,
      entryCount: snap.value.entryFiles.length,
      uncoveredCount,
      detail: `Resolved '${snap.value.scope.mode}' scope with ${String(snap.value.entryFiles.length)} entry file(s) and ${String(snap.value.exportCount)} protected export(s).`,
    };
  } finally {
    await opened.value.dispose();
  }
}
