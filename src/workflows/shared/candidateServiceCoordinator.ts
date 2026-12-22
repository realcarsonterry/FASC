import type {
  CandidateServiceHitEvidence,
  ExecutionAuthorization,
  ManagedServicePreparationFailureCode,
  ManagedServicePreparationOutcome,
  ManagedServiceProfile,
  TestTarget,
} from "../../modules/verification/public.js";
import {
  collectManagedServiceReservedKeys,
  isCandidateBuildAuthorized,
  isManagedServiceAuthorized,
  isValidExecutionAuthorization,
  validatePassEnvKeys,
} from "../../modules/verification/public.js";
import type { Result } from "../../shared/result.js";

export interface CandidateServiceLease {
  readonly instanceId: string;
  readonly candidateFingerprint: string;
  readonly serviceBaseUrl: string;
  readonly servicePort: number;
  readonly testEnvOverrides: Readonly<Record<string, string>>;
  readonly reservedEnvKeys: readonly string[];
  getHitEvidence(): CandidateServiceHitEvidence;
  stop(): Promise<void>;
}

export interface StartCandidateServicePlan {
  readonly worktreePath: string;
  readonly candidateFingerprint: string;
  readonly profile: ManagedServiceProfile;
  readonly dependencyEnvOverrides: Readonly<Record<string, string>>;
  readonly buildPassEnvKeys: readonly string[];
  readonly servicePassEnvKeys: readonly string[];
}

export interface CandidateServiceError {
  readonly code: ManagedServicePreparationFailureCode;
  readonly message: string;
}

export interface CandidateServiceRuntimePorts {
  startCandidateService?(
    plan: StartCandidateServicePlan,
    signal?: AbortSignal,
  ): Promise<Result<CandidateServiceLease, CandidateServiceError>>;
  loadManagedServiceProfile?(
    worktreePath: string,
    profileId: string,
  ): Promise<Result<ManagedServiceProfile, CandidateServiceError>>;
}

export interface PreparedCandidateServiceContext {
  readonly lease: CandidateServiceLease | null;
  readonly managedServiceOutcome: ManagedServicePreparationOutcome | undefined;
  readonly buildOutputDirs: readonly string[];
}

export type ResolvedManagedServiceProfile =
  | { readonly ok: true; readonly profile: ManagedServiceProfile; readonly buildOutputDirs: readonly string[] }
  | { readonly ok: false; readonly outcome: ManagedServicePreparationOutcome };

export async function resolveManagedServiceProfileForTarget(params: {
  readonly ports: CandidateServiceRuntimePorts;
  readonly worktreePath: string;
  readonly profileId: string;
  readonly explicitProfile?: ManagedServiceProfile;
}): Promise<ResolvedManagedServiceProfile> {
  if (params.explicitProfile !== undefined) {
    if (params.explicitProfile.profileId !== params.profileId) {
      return {
        ok: false,
        outcome: {
          status: "unverified",
          code: "SERVICE_PROFILE_INVALID",
          message: `Provided serviceProfile.profileId '${params.explicitProfile.profileId}' does not match requested testTarget.profileId '${params.profileId}'.`,
        },
      };
    }
    return {
      ok: true,
      profile: params.explicitProfile,
      buildOutputDirs: params.explicitProfile.buildOutputDirs ?? [],
    };
  }
  if (params.ports.loadManagedServiceProfile === undefined) {
    return {
      ok: false,
      outcome: {
        status: "unverified",
        code: "SERVICE_PROFILE_INVALID",
        message: `Managed service profile '${params.profileId}' cannot be loaded because no profile loader is configured.`,
      },
    };
  }
  const loaded = await params.ports.loadManagedServiceProfile(params.worktreePath, params.profileId);
  if (!loaded.ok) {
    return {
      ok: false,
      outcome: { status: "unverified", code: loaded.error.code, message: loaded.error.message },
    };
  }
  return {
    ok: true,
    profile: loaded.value,
    buildOutputDirs: loaded.value.buildOutputDirs ?? [],
  };
}

function checkServiceAuthorizations(params: {
  readonly profile: ManagedServiceProfile;
  readonly authorization?: ExecutionAuthorization;
}): ManagedServicePreparationOutcome | null {
  if (!isValidExecutionAuthorization(params.authorization)) {
    return {
      status: "needs_approval",
      missingScope: "project_test_execution",
      message:
        "Project test execution requires explicit 'project_test_execution' authorization before building or starting a managed candidate service.",
    };
  }
  if (params.profile.build !== undefined && !isCandidateBuildAuthorized(params.authorization)) {
    return {
      status: "needs_approval",
      missingScope: "candidate_build_execution",
      message: `Managed service profile '${params.profile.profileId}' defines a build command which requires explicit 'candidate_build_execution' authorization (--allow-build / allowCandidateBuildExecution: true); 'project_test_execution' does not grant build permission.`,
    };
  }
  if (!isManagedServiceAuthorized(params.authorization)) {
    return {
      status: "needs_approval",
      missingScope: "managed_service_execution",
      message: `Starting managed candidate service '${params.profile.profileId}' requires explicit 'managed_service_execution' authorization (--allow-managed-service / allowManagedServiceExecution: true); 'project_test_execution' does not grant service startup permission.`,
    };
  }
  return null;
}

function validateServicePassEnv(params: {
  readonly profile: ManagedServiceProfile;
  readonly passEnvKeys: readonly string[];
  readonly authorization?: ExecutionAuthorization;
}):
  | { readonly ok: true; readonly buildKeys: readonly string[]; readonly serviceKeys: readonly string[] }
  | { readonly ok: false; readonly outcome: ManagedServicePreparationOutcome } {
  const reservedKeys = collectManagedServiceReservedKeys(params.profile);
  const serviceCheck = validatePassEnvKeys({
    requestedKeys: params.passEnvKeys,
    targetProcess: "managed_service",
    reservedKeys,
    platform: process.platform,
    ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
  });
  if (!serviceCheck.ok) {
    return {
      ok: false,
      outcome:
        serviceCheck.error.code === "ENV_PASSTHROUGH_UNAUTHORIZED"
          ? { status: "needs_approval", missingScope: "managed_service_execution", message: serviceCheck.error.message }
          : { status: "unverified", code: "TEST_TARGET_UNVERIFIED", message: serviceCheck.error.message },
    };
  }
  if (params.profile.build === undefined) {
    return { ok: true, buildKeys: [], serviceKeys: serviceCheck.value };
  }
  const buildCheck = validatePassEnvKeys({
    requestedKeys: params.passEnvKeys,
    targetProcess: "candidate_build",
    reservedKeys,
    platform: process.platform,
    ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
  });
  if (!buildCheck.ok) {
    return {
      ok: false,
      outcome:
        buildCheck.error.code === "ENV_PASSTHROUGH_UNAUTHORIZED"
          ? { status: "needs_approval", missingScope: "candidate_build_execution", message: buildCheck.error.message }
          : { status: "unverified", code: "TEST_TARGET_UNVERIFIED", message: buildCheck.error.message },
    };
  }
  return { ok: true, buildKeys: buildCheck.value, serviceKeys: serviceCheck.value };
}

async function launchManagedService(params: {
  readonly ports: CandidateServiceRuntimePorts;
  readonly worktreePath: string;
  readonly candidateFingerprint: string;
  readonly profile: ManagedServiceProfile;
  readonly dependencyEnvOverrides: Readonly<Record<string, string>>;
  readonly buildPassEnvKeys: readonly string[];
  readonly servicePassEnvKeys: readonly string[];
  readonly buildOutputDirs: readonly string[];
  readonly signal?: AbortSignal;
}): Promise<PreparedCandidateServiceContext> {
  if (params.ports.startCandidateService === undefined) {
    return {
      lease: null,
      managedServiceOutcome: {
        status: "unverified",
        code: "TEST_TARGET_UNVERIFIED",
        message: "Managed candidate service execution is unavailable in this runtime; refusing to fall back to any existing service.",
        candidateFingerprint: params.candidateFingerprint,
      },
      buildOutputDirs: params.buildOutputDirs,
    };
  }
  const started = await params.ports.startCandidateService(
    {
      worktreePath: params.worktreePath,
      candidateFingerprint: params.candidateFingerprint,
      profile: params.profile,
      dependencyEnvOverrides: params.dependencyEnvOverrides,
      buildPassEnvKeys: params.buildPassEnvKeys,
      servicePassEnvKeys: params.servicePassEnvKeys,
    },
    params.signal,
  );
  if (!started.ok) {
    return {
      lease: null,
      managedServiceOutcome: {
        status: "unverified",
        code: started.error.code,
        message: started.error.message,
        candidateFingerprint: params.candidateFingerprint,
      },
      buildOutputDirs: params.buildOutputDirs,
    };
  }
  const lease = started.value;
  return {
    lease,
    managedServiceOutcome: {
      status: "ready",
      instanceId: lease.instanceId,
      candidateFingerprint: lease.candidateFingerprint,
      serviceBaseUrl: lease.serviceBaseUrl,
      testEnvOverrides: lease.testEnvOverrides,
      reservedEnvKeys: lease.reservedEnvKeys,
      getHitEvidence: () => lease.getHitEvidence(),
    },
    buildOutputDirs: params.buildOutputDirs,
  };
}

export async function prepareManagedCandidateService(params: {
  readonly ports: CandidateServiceRuntimePorts;
  readonly worktreePath: string;
  readonly candidateFingerprint: string;
  readonly testTarget?: TestTarget;
  readonly explicitProfile?: ManagedServiceProfile;
  readonly preResolvedProfile?: ResolvedManagedServiceProfile;
  readonly passEnvKeys: readonly string[];
  readonly dependencyEnvOverrides: Readonly<Record<string, string>>;
  readonly authorization?: ExecutionAuthorization;
  readonly signal?: AbortSignal;
}): Promise<PreparedCandidateServiceContext> {
  if (params.testTarget?.kind !== "managed-service") {
    return { lease: null, managedServiceOutcome: undefined, buildOutputDirs: [] };
  }
  const resolved =
    params.preResolvedProfile ??
    (await resolveManagedServiceProfileForTarget({
      ports: params.ports,
      worktreePath: params.worktreePath,
      profileId: params.testTarget.profileId,
      ...(params.explicitProfile !== undefined ? { explicitProfile: params.explicitProfile } : {}),
    }));
  if (!resolved.ok) {
    return { lease: null, managedServiceOutcome: resolved.outcome, buildOutputDirs: [] };
  }
  const profile = resolved.profile;
  const buildOutputDirs = resolved.buildOutputDirs;

  const envValidation = validateServicePassEnv({
    profile,
    passEnvKeys: params.passEnvKeys,
    ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
  });
  if (!envValidation.ok) {
    return { lease: null, managedServiceOutcome: envValidation.outcome, buildOutputDirs };
  }

  const authBlocker = checkServiceAuthorizations({
    profile,
    ...(params.authorization !== undefined ? { authorization: params.authorization } : {}),
  });
  if (authBlocker !== null) {
    return { lease: null, managedServiceOutcome: authBlocker, buildOutputDirs };
  }

  return launchManagedService({
    ports: params.ports,
    worktreePath: params.worktreePath,
    candidateFingerprint: params.candidateFingerprint,
    profile,
    dependencyEnvOverrides: params.dependencyEnvOverrides,
    buildPassEnvKeys: envValidation.buildKeys,
    servicePassEnvKeys: envValidation.serviceKeys,
    buildOutputDirs,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
  });
}
