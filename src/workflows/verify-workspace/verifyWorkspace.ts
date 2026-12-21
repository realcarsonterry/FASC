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
import { prepareManagedCandidateService } from "../shared/candidateServiceCoordinator.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { selectTypecheckSource } from "../shared/typecheckSourceSelector.js";
import type { SelectedTypecheckSource } from "../shared/typecheckSourceSelector.js";
import type { VerifyAnalysisSessionPort, VerifyWorkspacePorts } from "./ports.js";
import type {
  VerifyWorkflowError,
  VerifyWorkspaceInput,
  VerifyWorkspaceReport,
} from "./types.js";

const STANDALONE_LIMITATION_NOTE =
  "Standalone workspace verification has no baseline revision; Public API diff was skipped rather than assuming equivalence.";
const DEFAULT_EXTERNAL_TYPECHECK_TIMEOUT_MS = 60_000;

async function executeWithManagedSession<T>(
  session: VerifyAnalysisSessionPort,
  work: (activeSession: VerifyAnalysisSessionPort) => Promise<T>,
): Promise<T> {
  let hasPrimaryError = false;
  try {
    return await work(session);
  } catch (error: unknown) {
    hasPrimaryError = true;
    throw error;
  } finally {
    try {
      await session.dispose();
    } catch (disposeError: unknown) {
      if (!hasPrimaryError) {
        throw disposeError;
      }
    }
  }
}

function buildTypeDiagnosticsProvider(params: {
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

function buildPublicApiCaptureInput(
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

function buildVerifyPipelineInput(params: {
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

async function prepareVerifyServiceContext(
  ports: VerifyWorkspacePorts,
  input: VerifyWorkspaceInput,
) {
  let candidateFingerprint: string | undefined;
  if (ports.computeCandidateFingerprint !== undefined) {
    const fp = await ports.computeCandidateFingerprint(
      input.targetPath,
      input.serviceProfile?.buildOutputDirs,
    );
    if (fp.ok) candidateFingerprint = fp.value;
  }
  const serviceCtx = await prepareManagedCandidateService({
    ports,
    worktreePath: input.targetPath,
    candidateFingerprint: candidateFingerprint ?? "unavailable",
    ...(input.testTarget !== undefined ? { testTarget: input.testTarget } : {}),
    ...(input.serviceProfile !== undefined ? { explicitProfile: input.serviceProfile } : {}),
    passEnvKeys: input.passEnv ?? [],
    dependencyEnvOverrides: input.envOverrides ?? {},
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  return { candidateFingerprint, serviceCtx };
}

async function runVerificationForProject(params: {
  readonly ports: VerifyWorkspacePorts;
  readonly input: VerifyWorkspaceInput;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly session: VerifyAnalysisSessionPort;
}) {
  const { ports, input, projectUnit, session } = params;
  const capabilityMatrix = ports.getLanguageCapabilities?.(projectUnit.language) ?? null;
  const verificationProvider = ports.getVerificationProvider?.(projectUnit.language) ?? null;
  const selectedSource = await selectTypecheckSource({
    capabilityMatrix,
    verificationProvider,
    projectRootAbs: input.targetPath,
    projectUnit,
    ...(input.typecheckEngine !== undefined ? { requestedEngine: input.typecheckEngine } : {}),
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
  });

  const captured = await executeWithManagedSession(session, async (activeSession) => {
    const builtinDiagnostics =
      selectedSource.kind !== "builtin" || activeSession.supportsBuiltinTypeDiagnostics === false
        ? null
        : await activeSession.collectTypeDiagnostics();
    const captureInput = buildPublicApiCaptureInput(input);
    const publicApi =
      captureInput !== undefined
        ? await activeSession.capturePublicApi(captureInput)
        : await activeSession.capturePublicApi();
    return { builtinDiagnostics, publicApi };
  });

  const runtimeAvailability =
    verificationProvider !== null
      ? await verificationProvider.probeToolchain({ projectRootAbs: input.targetPath, projectUnit })
      : undefined;
  const { candidateFingerprint, serviceCtx } = await prepareVerifyServiceContext(ports, input);

  try {
    const candidateDriftTracker = ports.createCandidateDriftTracker?.(
      input.targetPath,
      serviceCtx.buildOutputDirs,
    );
    return await ports.runVerificationPipeline(
      buildVerifyPipelineInput({
        ports,
        input,
        projectUnit,
        capabilityMatrix,
        verificationProvider,
        runtimeAvailability,
        selectedSource,
        builtinDiagnostics: captured.builtinDiagnostics,
        publicApi: captured.publicApi,
        ...(candidateFingerprint !== undefined ? { candidateFingerprint } : {}),
        ...(serviceCtx.managedServiceOutcome !== undefined
          ? { managedServiceOutcome: serviceCtx.managedServiceOutcome }
          : {}),
        ...(candidateDriftTracker !== undefined ? { candidateDriftTracker } : {}),
      }),
    );
  } finally {
    await serviceCtx.lease?.stop().catch(() => undefined);
  }
}

export async function runVerifyWorkspace(
  ports: VerifyWorkspacePorts,
  input: VerifyWorkspaceInput,
): Promise<Result<VerifyWorkspaceReport, VerifyWorkflowError>> {
  const inspectInput =
    input.tsconfigPath !== undefined
      ? { targetPath: input.targetPath, tsconfigPath: input.tsconfigPath }
      : { targetPath: input.targetPath };

  const workspaceResult = await ports.inspectWorkspace(inspectInput);
  if (!workspaceResult.ok) {
    return err({ code: workspaceResult.error.code, message: workspaceResult.error.message });
  }

  const doctorReport = workspaceResult.value;
  const projectResult = resolveProjectUnit(
    doctorReport.descriptor.projects,
    {
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    { fallbackEmptyToTsconfigNotFound: ports.fallbackEmptyToTsconfigNotFound ?? true },
  );
  if (!projectResult.ok) {
    return err({ code: projectResult.error.code, message: projectResult.error.message });
  }

  const opened = await ports.openAnalysisSession({
    targetPath: input.targetPath,
    projectUnit: projectResult.value,
  });
  if (!opened.ok) {
    return err({ code: opened.error.code, message: opened.error.message });
  }

  const verification = await runVerificationForProject({
    ports,
    input,
    projectUnit: projectResult.value,
    session: opened.value,
  });

  return ok({
    schemaVersion: "1.0",
    workspace: doctorReport.descriptor,
    health: {
      status: doctorReport.status,
      checks: doctorReport.checks,
    },
    verification,
  });
}
