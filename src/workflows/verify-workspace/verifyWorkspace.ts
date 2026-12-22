import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { sanitizeVerificationReport } from "../evidence/index.js";
import {
  prepareManagedCandidateService,
  resolveManagedServiceProfileForTarget,
} from "../shared/candidateServiceCoordinator.js";
import type { ResolvedManagedServiceProfile } from "../shared/candidateServiceCoordinator.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { selectTypecheckSource } from "../shared/typecheckSourceSelector.js";
import type { VerifyAnalysisSessionPort, VerifyWorkspacePorts } from "./ports.js";
import type {
  VerifyWorkflowError,
  VerifyWorkspaceInput,
  VerifyWorkspaceReport,
} from "./types.js";
import { buildPublicApiCaptureInput, buildVerifyPipelineInput } from "./verifyPipelineBuilder.js";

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

async function anchorVerifyCandidateSnapshot(
  ports: VerifyWorkspacePorts,
  input: VerifyWorkspaceInput,
) {
  let preResolvedProfile: ResolvedManagedServiceProfile | undefined;
  let buildOutputDirs: readonly string[] = input.serviceProfile?.buildOutputDirs ?? [];
  if (input.testTarget?.kind === "managed-service") {
    preResolvedProfile = await resolveManagedServiceProfileForTarget({
      ports,
      worktreePath: input.targetPath,
      profileId: input.testTarget.profileId,
      ...(input.serviceProfile !== undefined ? { explicitProfile: input.serviceProfile } : {}),
    });
    buildOutputDirs = preResolvedProfile.ok ? preResolvedProfile.buildOutputDirs : [];
  }

  const candidateDriftTracker = ports.createCandidateDriftTracker?.(
    input.targetPath,
    buildOutputDirs,
  );
  if (candidateDriftTracker !== undefined) {
    await candidateDriftTracker.captureBeforeTests();
  }

  let candidateFingerprint: string | undefined;
  if (ports.computeCandidateFingerprint !== undefined) {
    const fp = await ports.computeCandidateFingerprint(input.targetPath, buildOutputDirs);
    if (fp.ok) candidateFingerprint = fp.value;
  }
  return { preResolvedProfile, candidateDriftTracker, candidateFingerprint };
}

async function prepareVerifyServiceContext(
  ports: VerifyWorkspacePorts,
  input: VerifyWorkspaceInput,
) {
  const { preResolvedProfile, candidateDriftTracker, candidateFingerprint } =
    await anchorVerifyCandidateSnapshot(ports, input);

  const serviceCtx = await prepareManagedCandidateService({
    ports,
    worktreePath: input.targetPath,
    candidateFingerprint: candidateFingerprint ?? "unavailable",
    ...(input.testTarget !== undefined ? { testTarget: input.testTarget } : {}),
    ...(input.serviceProfile !== undefined ? { explicitProfile: input.serviceProfile } : {}),
    ...(preResolvedProfile !== undefined ? { preResolvedProfile } : {}),
    passEnvKeys: input.passEnv ?? [],
    dependencyEnvOverrides: input.envOverrides ?? {},
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  return { candidateFingerprint, candidateDriftTracker, serviceCtx };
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
  const { candidateFingerprint, candidateDriftTracker, serviceCtx } =
    await prepareVerifyServiceContext(ports, input);

  try {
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

function selectProjectsSupportingVerification(
  ports: VerifyWorkspacePorts,
  projects: readonly ProjectUnitDescriptor[],
  projectId: string | undefined,
  tsconfigPath: string | undefined,
): readonly ProjectUnitDescriptor[] {
  if (projectId !== undefined || tsconfigPath !== undefined || projects.length < 2) {
    return projects;
  }
  const supported = projects.filter((unit) => {
    const caps = ports.getLanguageCapabilities?.(unit.language);
    if (caps === undefined || caps === null) return true;
    return (
      caps.capabilities.gate_typecheck.status !== "unsupported" ||
      caps.capabilities.gate_public_api.status !== "unsupported" ||
      caps.capabilities.gate_project_tests.status !== "unsupported"
    );
  });
  return supported.length > 0 ? supported : projects;
}

function checkVerificationSupported(
  ports: VerifyWorkspacePorts,
  projectUnit: ProjectUnitDescriptor,
): VerifyWorkflowError | null {
  const capabilities = ports.getLanguageCapabilities?.(projectUnit.language) ?? null;
  if (
    capabilities !== null &&
    capabilities.capabilities.gate_typecheck.status === "unsupported" &&
    capabilities.capabilities.gate_public_api.status === "unsupported" &&
    capabilities.capabilities.gate_project_tests.status === "unsupported"
  ) {
    return {
      code: "CAPABILITY_UNSUPPORTED",
      message: `Language '${projectUnit.language}' only supports read-only dependency graph analysis; verification gates (typecheck, public_api, project_tests) are unsupported.`,
    };
  }
  return null;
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
  const candidateProjects = selectProjectsSupportingVerification(
    ports,
    doctorReport.descriptor.projects,
    input.projectId,
    input.tsconfigPath,
  );
  const projectResult = resolveProjectUnit(
    candidateProjects,
    {
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    { fallbackEmptyToTsconfigNotFound: ports.fallbackEmptyToTsconfigNotFound ?? true },
  );
  if (!projectResult.ok) {
    return err({ code: projectResult.error.code, message: projectResult.error.message });
  }

  const unsupported = checkVerificationSupported(ports, projectResult.value);
  if (unsupported !== null) {
    return err(unsupported);
  }

  const opened = await ports.openAnalysisSession({
    targetPath: input.targetPath,
    projectUnit: projectResult.value,
  });
  if (!opened.ok) {
    return err({ code: opened.error.code, message: opened.error.message });
  }

  const rawVerification = await runVerificationForProject({
    ports,
    input,
    projectUnit: projectResult.value,
    session: opened.value,
  });
  const redactedValues =
    input.passEnv !== undefined && input.passEnv.length > 0
      ? ports.readPassEnvValuesForRedaction?.(input.passEnv)
      : undefined;
  const verification = sanitizeVerificationReport(rawVerification, {
    workspaceRoot: input.targetPath,
    ...(redactedValues !== undefined && redactedValues.length > 0 ? { redactedValues } : {}),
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
