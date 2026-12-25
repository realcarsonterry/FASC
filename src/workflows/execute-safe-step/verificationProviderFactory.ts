import type {
  ApiScopeRequest,
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  RuntimeToolchainAvailability,
  VerificationProviderPort,
  WorktreeDependencyContextSummary,
} from "../../languages/contracts/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import type {
  ApplicationAlternativeVerificationKind,
  ArchitectureFitnessProviderPort,
  CandidateDriftTrackerPort,
  ExecutionAuthorization as VerificationExecutionAuthorization,
  ManagedServicePreparationOutcome,
  ManagedServiceProfile,
  ProjectTestCommandResolverPort,
  PublicApiProviderPort,
  RunVerificationPipelineInput,
  StructuralGoalRequest,
  TestTarget,
  TypeDiagnosticsProviderPort,
  VerificationPolicy,
} from "../../modules/verification/public.js";
import { enrichFitnessWithSymbolMetrics } from "./symbolMetricsCapture.js";
import { err, ok } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { BaselineEvidence } from "./baselineCapture.js";
import type { PreparedChangeExecution } from "./changeAdapter.js";
import { createCandidateExternalChecksPort } from "./externalChecksCollector.js";
import type {
  ExecuteSafeRefactorPorts,
  SafeRefactorAnalysisSessionPort,
  SafeRefactorTransactionPort,
} from "./ports.js";

const DEFAULT_CANDIDATE_TYPECHECK_TIMEOUT_MS = 60_000;

export interface RunCandidateInput {
  readonly transaction: SafeRefactorTransactionPort;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly execution: PreparedChangeExecution;
  readonly baseline: BaselineEvidence;
  readonly approvedDeleteFingerprints?: Readonly<Record<WorkspacePath, string>>;
  readonly requiredDeleteApprovalPaths?: readonly WorkspacePath[];
  readonly languageDependencyContext?: WorktreeDependencyContextSummary;
  readonly requireFullToolchain?: boolean;
  readonly policy?: VerificationPolicy;
  readonly structuralGoal?: StructuralGoalRequest;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
  readonly executionAuthorization?: VerificationExecutionAuthorization;
  readonly passEnv?: readonly string[];
  readonly testTarget?: TestTarget;
  readonly serviceProfile?: ManagedServiceProfile;
  readonly alternativeVerification?: ApplicationAlternativeVerificationKind;
  readonly dependencyInstallTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface BuildCandidatePipelineParams {
  readonly ports: ExecuteSafeRefactorPorts;
  readonly candidateSession: SafeRefactorAnalysisSessionPort;
  readonly input: RunCandidateInput;
  readonly capabilityMatrix: LanguageCapabilityMatrix | null;
  readonly verificationProvider: VerificationProviderPort | null;
  readonly runtimeAvailability: RuntimeToolchainAvailability | undefined;
  readonly readonlyLookupRoots: readonly string[];
  readonly mergedEnvOverrides: Readonly<Record<string, string>>;
  readonly appliedFiles?: readonly WorkspacePath[];
  readonly candidateFingerprint?: string;
  readonly managedServiceOutcome?: ManagedServicePreparationOutcome;
  readonly candidateDriftTracker?: CandidateDriftTrackerPort;
}

function resolvePublicApiPolicy(
  input: RunCandidateInput,
  basePolicy: VerificationPolicy,
): VerificationPolicy["publicApi"] {
  const alt =
    input.publicApiScope?.mode === "application"
      ? (input.alternativeVerification ?? basePolicy.publicApi.applicationAlternativeVerification)
      : undefined;
  return {
    ...basePolicy.publicApi,
    ...(alt !== undefined ? { applicationAlternativeVerification: alt } : {}),
  };
}

function resolveTestFileMatcher(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
  basePolicy: VerificationPolicy,
): ((filePath: WorkspacePath) => boolean) | undefined {
  if (basePolicy.architectureFitness.isTestFilePath !== undefined) {
    return basePolicy.architectureFitness.isTestFilePath;
  }
  const syntaxSupport = ports.getSyntaxSupport?.(input.projectUnit.language) ?? ports.syntaxSupport;
  return syntaxSupport !== undefined
    ? (filePath: WorkspacePath) => syntaxSupport.isTestFilePath(filePath, input.projectUnit.rootPath)
    : undefined;
}

function resolveArchitectureFitnessPolicy(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
  basePolicy: VerificationPolicy,
  appliedFiles?: readonly WorkspacePath[],
): VerificationPolicy["architectureFitness"] {
  const fitnessContext = input.execution.step.fitnessContext;
  const isTestFilePath = resolveTestFileMatcher(ports, input, basePolicy);
  const structuralGoal =
    input.structuralGoal ??
    fitnessContext?.structuralGoal ??
    basePolicy.architectureFitness.structuralGoal;
  const touchedFiles =
    appliedFiles !== undefined && appliedFiles.length > 0
      ? [...new Set([...input.execution.step.affectedFiles, ...appliedFiles])]
      : input.execution.step.affectedFiles;
  return {
    ...basePolicy.architectureFitness,
    touchedFiles,
    requireCycleReduction:
      basePolicy.architectureFitness.requireCycleReduction || fitnessContext?.patchIntent === "break_cycle",
    ...(structuralGoal !== undefined ? { structuralGoal } : {}),
    ...(isTestFilePath !== undefined ? { isTestFilePath } : {}),
    ...(fitnessContext?.mode !== undefined ? { mode: fitnessContext.mode } : {}),
    ...(fitnessContext?.patchIntent !== undefined ? { patchIntent: fitnessContext.patchIntent } : {}),
  };
}

export function buildEffectiveVerificationPolicy(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
  appliedFiles?: readonly WorkspacePath[],
): VerificationPolicy {
  const basePolicy =
    input.execution.step.verificationPolicyOverride ??
    input.policy ??
    DEFAULT_REFACTOR_VERIFICATION_POLICY;
  return {
    ...basePolicy,
    publicApi: resolvePublicApiPolicy(input, basePolicy),
    architectureFitness: resolveArchitectureFitnessPolicy(ports, input, basePolicy, appliedFiles),
  };
}

function createExternalCandidateDiagnosticsProvider(params: {
  readonly input: RunCandidateInput;
  readonly verificationProvider: VerificationProviderPort;
  readonly runtimeAvailability: RuntimeToolchainAvailability | undefined;
  readonly readonlyLookupRoots: readonly string[];
  readonly mergedEnvOverrides: Readonly<Record<string, string>>;
  readonly isLocalTsc: boolean;
}): TypeDiagnosticsProviderPort {
  const {
    input,
    verificationProvider,
    runtimeAvailability,
    readonlyLookupRoots,
    mergedEnvOverrides,
    isLocalTsc,
  } = params;
  return {
    collectBaseline: () => input.baseline.diagnostics,
    async collectCandidate() {
      if (!isLocalTsc && runtimeAvailability !== undefined && !runtimeAvailability.typecheck.available) {
        return err({ code: "TOOL_NOT_AVAILABLE", message: runtimeAvailability.typecheck.detail });
      }
      const collected = await verificationProvider.collectTypeDiagnostics({
        workspaceRootAbs: input.transaction.worktreePath,
        projectRootAbs: input.transaction.worktreePath,
        projectUnit: input.projectUnit,
        ...(readonlyLookupRoots.length > 0 ? { readonlyLookupRoots } : {}),
        envOverrides: mergedEnvOverrides,
        timeoutMs: DEFAULT_CANDIDATE_TYPECHECK_TIMEOUT_MS,
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      });
      return collected.ok
        ? ok(collected.value)
        : err({ code: collected.error.code, message: collected.error.message });
    },
  };
}

function buildCandidateDiagnosticsProvider(params: {
  readonly input: RunCandidateInput;
  readonly candidateSession: SafeRefactorAnalysisSessionPort;
  readonly capabilityMatrix: LanguageCapabilityMatrix | null;
  readonly verificationProvider: VerificationProviderPort | null;
  readonly runtimeAvailability: RuntimeToolchainAvailability | undefined;
  readonly readonlyLookupRoots: readonly string[];
  readonly mergedEnvOverrides: Readonly<Record<string, string>>;
}): TypeDiagnosticsProviderPort {
  const { input, candidateSession, capabilityMatrix, verificationProvider } = params;
  const baselineSource = input.baseline.typecheckSource;
  if (baselineSource?.kind === "unauthorized_local") {
    return {
      collectBaseline: () => input.baseline.diagnostics,
      collectCandidate: () =>
        err({ code: "EXECUTION_AUTHORIZATION_REQUIRED", message: baselineSource.message }),
    };
  }
  if (baselineSource?.kind === "local_unavailable") {
    return {
      collectBaseline: () => input.baseline.diagnostics,
      collectCandidate: () => err({ code: "TOOL_NOT_AVAILABLE", message: baselineSource.message }),
    };
  }
  const useExternalProvider =
    baselineSource?.kind === "local_tsc" ||
    baselineSource?.kind === "external_toolchain" ||
    (baselineSource === undefined && capabilityMatrix?.typecheckSource === "external_toolchain");
  if (useExternalProvider && verificationProvider !== null) {
    return createExternalCandidateDiagnosticsProvider({
      input,
      verificationProvider,
      runtimeAvailability: params.runtimeAvailability,
      readonlyLookupRoots: params.readonlyLookupRoots,
      mergedEnvOverrides: params.mergedEnvOverrides,
      isLocalTsc: baselineSource?.kind === "local_tsc",
    });
  }
  return {
    collectBaseline: () => input.baseline.diagnostics,
    collectCandidate: () => candidateSession.collectTypeDiagnostics(),
  };
}

function resolveCandidateTestCommandPort(
  ports: ExecuteSafeRefactorPorts,
  verificationProvider: VerificationProviderPort | null,
  projectUnit: ProjectUnitDescriptor,
  readonlyLookupRoots: readonly string[],
): ProjectTestCommandResolverPort | undefined {
  if (verificationProvider !== null) {
    return ({ workspaceRootAbs, projectRootAbs }) =>
      verificationProvider.resolveTestCommand({
        workspaceRootAbs,
        projectRootAbs,
        projectUnit,
        ...(readonlyLookupRoots.length > 0 ? { readonlyLookupRoots } : {}),
      });
  }
  return ports.testCommandResolver;
}

function buildStaticCandidateProviders(
  params: BuildCandidatePipelineParams,
  effectivePolicy: VerificationPolicy,
) {
  const { input, candidateSession, readonlyLookupRoots, mergedEnvOverrides } = params;
  const externalChecksProvider = createCandidateExternalChecksPort({
    plan: input.baseline.externalChecks,
    worktreeRootAbs: input.transaction.worktreePath,
    projectUnit: input.projectUnit,
    touchedFiles: effectivePolicy.architectureFitness.touchedFiles,
    readonlyLookupRoots,
    envOverrides: mergedEnvOverrides,
    timeoutMsPerTool: effectivePolicy.externalChecks.timeoutMsPerTool,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  return {
    publicApiProvider: {
      captureBaseline: () => input.baseline.publicApi,
      // The candidate is always re-captured INSIDE the frozen baseline logical scope, so
      // deleting an entry or shrinking `exports` can never silently approve itself.
      captureCandidate: () => {
        const baselineSnapshot = input.baseline.publicApi.ok ? input.baseline.publicApi.value : null;
        if (baselineSnapshot !== null) {
          return candidateSession.capturePublicApi({ frozenScope: baselineSnapshot.scope });
        }
        if (input.publicApiEntryFiles !== undefined) {
          return candidateSession.capturePublicApi({ entryFiles: input.publicApiEntryFiles });
        }
        if (input.publicApiScope !== undefined) {
          return candidateSession.capturePublicApi({ scope: input.publicApiScope });
        }
        return candidateSession.capturePublicApi();
      },
    } satisfies PublicApiProviderPort,
    architectureFitnessProvider: {
      captureBaseline: () => ok(input.baseline.architectureFitness),
      async captureCandidate() {
        const res = await candidateSession.captureArchitectureFitness();
        if (!res.ok) return res;
        const enriched = await enrichFitnessWithSymbolMetrics({
          session: candidateSession,
          snapshot: res.value,
          structuralGoal: effectivePolicy.architectureFitness.structuralGoal,
          affectedFiles: effectivePolicy.architectureFitness.touchedFiles,
        });
        return ok(enriched);
      },
    } satisfies ArchitectureFitnessProviderPort,
    ...(externalChecksProvider !== undefined ? { externalChecksProvider } : {}),
  };
}

function buildCandidateTestProvenanceContext(
  params: BuildCandidatePipelineParams,
): NonNullable<RunVerificationPipelineInput["testProvenanceContext"]> {
  return {
    ...(params.candidateFingerprint !== undefined
      ? { candidateFingerprint: params.candidateFingerprint }
      : {}),
    ...(params.input.testTarget !== undefined ? { testTarget: params.input.testTarget } : {}),
    ...(params.input.passEnv !== undefined ? { passEnvKeys: params.input.passEnv } : {}),
    ...(params.managedServiceOutcome !== undefined
      ? { managedServiceOutcome: params.managedServiceOutcome }
      : {}),
    ...(params.candidateDriftTracker !== undefined
      ? { candidateDriftTracker: params.candidateDriftTracker }
      : {}),
  };
}

export function buildCandidatePipelineInput(
  params: BuildCandidatePipelineParams,
): RunVerificationPipelineInput {
  const { ports, candidateSession, input, capabilityMatrix, verificationProvider } = params;
  const { runtimeAvailability, readonlyLookupRoots, mergedEnvOverrides } = params;
  const effectivePolicy = buildEffectiveVerificationPolicy(ports, input, params.appliedFiles);
  const testCommandResolver = resolveCandidateTestCommandPort(
    ports,
    verificationProvider,
    input.projectUnit,
    readonlyLookupRoots,
  );
  return {
    workspacePath: input.transaction.worktreePath,
    projectRootPath: input.projectUnit.rootPath,
    policy: effectivePolicy,
    ...(capabilityMatrix !== null ? { capabilityMatrix } : {}),
    ...(runtimeAvailability !== undefined ? { runtimeToolchainAvailability: runtimeAvailability } : {}),
    policyResolutionOptions: {
      mode: input.execution.step.fitnessContext?.mode ?? ("refactor" as const),
      ...(input.requireFullToolchain !== undefined
        ? { requireFullToolchain: input.requireFullToolchain }
        : {}),
    },
    typeDiagnosticsProvider: buildCandidateDiagnosticsProvider({
      input,
      candidateSession,
      capabilityMatrix,
      verificationProvider,
      runtimeAvailability,
      readonlyLookupRoots,
      mergedEnvOverrides,
    }),
    ...buildStaticCandidateProviders(params, effectivePolicy),
    envOverrides: mergedEnvOverrides,
    additionalLimitations: [
      ...input.transaction.dependencyContext.limitations,
      ...(input.languageDependencyContext?.limitations ?? []),
      ...(input.execution.step.extraLimitations ?? []),
    ],
    ...(testCommandResolver !== undefined ? { testCommandResolver } : {}),
    ...(input.executionAuthorization !== undefined ? { authorization: input.executionAuthorization } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(ports.processRunner !== undefined ? { processRunner: ports.processRunner } : {}),
    testProvenanceContext: buildCandidateTestProvenanceContext(params),
  };
}
