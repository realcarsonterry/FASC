import type {
  CaptureUnifiedPublicApiInput,
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  RuntimeToolchainAvailability,
  VerificationProviderPort,
} from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import { STANDALONE_VERIFY_POLICY } from "../../modules/verification/public.js";
import type {
  CandidateDriftTrackerPort,
  ManagedServicePreparationOutcome,
  ProjectTestCommandResolverPort,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
} from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { SelectedTypecheckSource } from "../shared/typecheckSourceSelector.js";
import type { VerifyWorkspacePorts } from "./ports.js";
import type { VerifyWorkspaceInput } from "./types.js";

const STANDALONE_LIMITATION_NOTE =
  "Standalone workspace verification has no baseline revision; Public API diff was skipped rather than assuming equivalence.";
const DEFAULT_EXTERNAL_TYPECHECK_TIMEOUT_MS = 60_000;

export function buildTypeDiagnosticsProvider(params: {
  readonly input: VerifyWorkspaceInput;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly verificationProvider: VerificationProviderPort | null;
  readonly runtimeAvailability: RuntimeToolchainAvailability | undefined;
  readonly selectedSource: SelectedTypecheckSource;
  readonly builtinDiagnostics: Result<TypeDiagnosticsReport, AnalysisError> | null;
}): TypeDiagnosticsProviderPort {
  const {
    input,
    projectUnit,
    verificationProvider,
    runtimeAvailability,
    selectedSource,
    builtinDiagnostics,
  } = params;
  if (selectedSource.kind === "unauthorized_local") {
    return {
      collectCandidate: () =>
        err({ code: "EXECUTION_AUTHORIZATION_REQUIRED", message: selectedSource.message }),
    };
  }
  if (selectedSource.kind === "local_unavailable") {
    return {
      collectCandidate: () =>
        err({ code: "TOOL_NOT_AVAILABLE", message: selectedSource.message }),
    };
  }
  if (
    (selectedSource.kind === "external_toolchain" || selectedSource.kind === "local_tsc") &&
    verificationProvider !== null
  ) {
    return {
      async collectCandidate() {
        if (
          selectedSource.kind === "external_toolchain" &&
          runtimeAvailability !== undefined &&
          !runtimeAvailability.typecheck.available
        ) {
          return err({
            code: "TOOL_NOT_AVAILABLE",
            message: runtimeAvailability.typecheck.detail,
          });
        }
        const collected = await verificationProvider.collectTypeDiagnostics({
          workspaceRootAbs: input.targetPath,
          projectRootAbs: input.targetPath,
          projectUnit,
          timeoutMs: DEFAULT_EXTERNAL_TYPECHECK_TIMEOUT_MS,
          ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        });
        return collected.ok
          ? ok(collected.value)
          : err({ code: collected.error.code, message: collected.error.message });
      },
    };
  }

  return {
    collectCandidate: () =>
      builtinDiagnostics !== null
        ? builtinDiagnostics
        : err({
            code: "DIAGNOSTICS_UNAVAILABLE",
            message: "No type diagnostics provider was available for this project.",
          }),
  };
}

export function buildPublicApiCaptureInput(
  input: VerifyWorkspaceInput,
): CaptureUnifiedPublicApiInput | undefined {
  if (input.publicApiEntryFiles === undefined && input.publicApiScope === undefined) {
    return undefined;
  }
  return {
    ...(input.publicApiEntryFiles !== undefined
      ? { entryFiles: input.publicApiEntryFiles }
      : {}),
    ...(input.publicApiScope !== undefined ? { scope: input.publicApiScope } : {}),
  };
}

function resolveTestCommandPort(
  ports: VerifyWorkspacePorts,
  verificationProvider: VerificationProviderPort | null,
  projectUnit: ProjectUnitDescriptor,
): ProjectTestCommandResolverPort | undefined {
  if (verificationProvider !== null) {
    return ({ workspaceRootAbs, projectRootAbs }) =>
      verificationProvider.resolveTestCommand({ workspaceRootAbs, projectRootAbs, projectUnit });
  }
  return ports.testCommandResolver;
}

export function buildVerifyPipelineInput(params: {
  readonly ports: VerifyWorkspacePorts;
  readonly input: VerifyWorkspaceInput;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly capabilityMatrix: LanguageCapabilityMatrix | null;
  readonly verificationProvider: VerificationProviderPort | null;
  readonly runtimeAvailability: RuntimeToolchainAvailability | undefined;
  readonly selectedSource: SelectedTypecheckSource;
  readonly builtinDiagnostics: Result<TypeDiagnosticsReport, AnalysisError> | null;
  readonly publicApi: Result<PublicApiSnapshot, AnalysisError>;
  readonly candidateFingerprint?: string;
  readonly managedServiceOutcome?: ManagedServicePreparationOutcome;
  readonly candidateDriftTracker?: CandidateDriftTrackerPort;
}) {
  const {
    ports,
    input,
    projectUnit,
    capabilityMatrix,
    verificationProvider,
    runtimeAvailability,
    selectedSource,
    builtinDiagnostics,
    publicApi,
  } = params;
  const testCommandResolver = resolveTestCommandPort(ports, verificationProvider, projectUnit);
  return {
    workspacePath: input.targetPath,
    projectRootPath: projectUnit.rootPath,
    policy: input.policy ?? STANDALONE_VERIFY_POLICY,
    ...(capabilityMatrix !== null ? { capabilityMatrix } : {}),
    ...(runtimeAvailability !== undefined
      ? { runtimeToolchainAvailability: runtimeAvailability }
      : {}),
    policyResolutionOptions: {
      mode: "refactor" as const,
      ...(input.requireFullToolchain !== undefined
        ? { requireFullToolchain: input.requireFullToolchain }
        : {}),
    },
    typeDiagnosticsProvider: buildTypeDiagnosticsProvider({
      input,
      projectUnit,
      verificationProvider,
      runtimeAvailability,
      selectedSource,
      builtinDiagnostics,
    }),
    publicApiProvider: { captureCandidate: () => publicApi } satisfies PublicApiProviderPort,
    additionalLimitations: [STANDALONE_LIMITATION_NOTE],
    ...(testCommandResolver !== undefined ? { testCommandResolver } : {}),
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(ports.processRunner !== undefined ? { processRunner: ports.processRunner } : {}),
    testProvenanceContext: {
      ...(params.candidateFingerprint !== undefined
        ? { candidateFingerprint: params.candidateFingerprint }
        : {}),
      ...(input.testTarget !== undefined ? { testTarget: input.testTarget } : {}),
      ...(input.passEnv !== undefined ? { passEnvKeys: input.passEnv } : {}),
      ...(params.managedServiceOutcome !== undefined
        ? { managedServiceOutcome: params.managedServiceOutcome }
        : {}),
      ...(params.candidateDriftTracker !== undefined
        ? { candidateDriftTracker: params.candidateDriftTracker }
        : {}),
    },
  };
}
