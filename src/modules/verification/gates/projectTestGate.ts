import type { ProjectTestCommandSpec } from "../../../languages/contracts/public.js";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { getMinimalAllowedEnvKeys } from "../../../platform/process/envSanitizer.js";
import { runProcess } from "../../../platform/process/runProcess.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { isValidExecutionAuthorization } from "../domain/aggregateDecision.js";
import type {
  ManagedServicePreparationOutcome,
  TestTarget,
} from "../domain/testTargetTypes.js";
import type {
  ExecutionAuthorization,
  ProjectTestEnvironmentFingerprint,
  VerificationGateReport,
  VerificationPolicy,
} from "../domain/verificationTypes.js";
import type {
  CandidateDriftTrackerPort,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
} from "../ports.js";
import {
  UNVERIFIED_TARGET_LIMITATION,
  computePolicyFingerprint,
  readPassEnvValuesForRedaction,
  resolveCandidateFingerprint,
  resolveToolchainFingerprint,
} from "./projectTestProvenance.js";
import {
  buildExecutedTestReport,
  evaluateFinalTestOutcome,
  mergeGateEnvOverrides,
} from "./projectTestReporting.js";
import {
  buildStaticProjectTestReport,
  evaluatePreExecutionTargetGuards,
  makeProjectTestProvenance,
  mapProcessErrorReport,
} from "./projectTestTargetGuard.js";
import type { ResolvedProvenanceBase } from "./projectTestTargetGuard.js";

export interface ProjectTestGateInput {
  readonly workspacePath: string;
  readonly projectRootPath?: ProjectRootPath;
  readonly testCommandResolver: ProjectTestCommandResolverPort;
  readonly policy: VerificationPolicy["projectTests"];
  readonly authorization?: ExecutionAuthorization;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly processRunner?: ProcessRunnerPort;
  readonly testTarget?: TestTarget;
  readonly passEnvKeys?: readonly string[];
  readonly candidateFingerprint?: string;
  readonly toolchainFingerprint?: string;
  readonly policyFingerprint?: string;
  readonly managedServiceOutcome?: ManagedServicePreparationOutcome;
  readonly candidateDriftTracker?: CandidateDriftTrackerPort;
}

const DEFAULT_PROCESS_RUNNER: ProcessRunnerPort = { run: (options) => runProcess(options) };

function buildGateEnvFingerprint(
  mergedEnvOverrides: Readonly<Record<string, string>>,
  extraAllowedKeys: readonly string[],
  validatedPassEnvKeys: readonly string[],
): ProjectTestEnvironmentFingerprint {
  return {
    platform: process.platform,
    nodeVersion: process.version,
    allowedEnvKeys: [...new Set([...getMinimalAllowedEnvKeys(), ...extraAllowedKeys])],
    overrideEnvKeys: Object.keys(mergedEnvOverrides).sort(),
    ...(validatedPassEnvKeys.length > 0 ? { passedEnvKeys: validatedPassEnvKeys } : {}),
  };
}

async function runAuthorizedTestProcess(params: {
  readonly input: ProjectTestGateInput;
  readonly spec: ProjectTestCommandSpec;
  readonly mergedEnvOverrides: Readonly<Record<string, string>>;
  readonly extraAllowedKeys: readonly string[];
}) {
  const { input, spec, mergedEnvOverrides, extraAllowedKeys } = params;
  if (input.candidateDriftTracker !== undefined) {
    await input.candidateDriftTracker.captureBeforeTests();
  }
  const runner = input.processRunner ?? DEFAULT_PROCESS_RUNNER;
  return runner.run({
    command: spec.command,
    args: spec.args,
    cwd: spec.cwdAbs,
    timeoutMs: input.policy.timeoutMs,
    maxStdoutBytes: input.policy.maxStdoutBytes,
    maxStderrBytes: input.policy.maxStderrBytes,
    envOverrides: mergedEnvOverrides,
    ...(extraAllowedKeys.length > 0 ? { extraAllowedEnvKeys: extraAllowedKeys } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
}

async function executeAuthorizedTests(params: {
  readonly input: ProjectTestGateInput;
  readonly sanitizeRoots: readonly string[];
  readonly spec: ProjectTestCommandSpec;
  readonly provenanceBase: ResolvedProvenanceBase;
  readonly validatedPassEnvKeys: readonly string[];
  readonly startedAt: number;
}): Promise<VerificationGateReport> {
  const { input, sanitizeRoots, spec, provenanceBase, validatedPassEnvKeys, startedAt } = params;
  const managedReady =
    input.managedServiceOutcome?.status === "ready" ? input.managedServiceOutcome : undefined;
  const mergedEnvOverrides = mergeGateEnvOverrides(
    spec.envOverrides,
    input.envOverrides,
    managedReady?.testEnvOverrides,
  );
  const extraAllowedKeys = [...new Set([...(spec.extraAllowedEnvKeys ?? []), ...validatedPassEnvKeys])];
  const envFingerprint = buildGateEnvFingerprint(
    mergedEnvOverrides,
    extraAllowedKeys,
    validatedPassEnvKeys,
  );
  const secretValues = readPassEnvValuesForRedaction(validatedPassEnvKeys);

  const runResult = await runAuthorizedTestProcess({
    input,
    spec,
    mergedEnvOverrides,
    extraAllowedKeys,
  });

  const elapsed = Date.now() - startedAt;
  if (!runResult.ok) {
    return mapProcessErrorReport(
      runResult.error,
      spec,
      envFingerprint,
      provenanceBase,
      elapsed,
      sanitizeRoots,
      secretValues,
    );
  }
  const driftResult =
    input.candidateDriftTracker !== undefined
      ? await input.candidateDriftTracker.checkAfterTests()
      : null;
  const finalOutcome = evaluateFinalTestOutcome({
    output: runResult.value,
    driftResult,
    managedReady,
    expectedCandidateFingerprint: provenanceBase.candidateFingerprint,
  });
  return buildExecutedTestReport({
    policy: input.policy,
    spec,
    output: runResult.value,
    finalOutcome,
    envFingerprint,
    provenanceBase,
    sanitizeRoots,
    secretValues,
    elapsed,
  });
}

function buildProvenanceBase(
  canonicalRoot: string,
  input: ProjectTestGateInput,
): ResolvedProvenanceBase {
  const testTarget: TestTarget = input.testTarget ?? { kind: "self-contained" };
  return {
    testTarget,
    candidateFingerprint: resolveCandidateFingerprint(canonicalRoot, input.candidateFingerprint),
    toolchainFingerprint: resolveToolchainFingerprint(input.toolchainFingerprint),
    policyFingerprint: input.policyFingerprint ?? computePolicyFingerprint(input.policy, testTarget),
  };
}

async function resolveAndAuthorizeCommand(params: {
  readonly input: ProjectTestGateInput;
  readonly canonicalRoot: string;
  readonly projectRootAbs: string;
  readonly provenanceBase: ResolvedProvenanceBase;
  readonly startedAt: number;
}): Promise<ProjectTestCommandSpec | VerificationGateReport> {
  const resolution = await params.input.testCommandResolver({
    workspaceRootAbs: params.canonicalRoot,
    projectRootAbs: params.projectRootAbs,
  });
  if (resolution.kind !== "command") {
    return buildStaticProjectTestReport(
      resolution.kind === "skipped" ? "skipped" : "inconclusive",
      resolution.reasonCode,
      resolution.message,
      Date.now() - params.startedAt,
      {
        scriptPresent: resolution.reasonCode === "TEST_RUNNER_UNAVAILABLE",
        authorized: isValidExecutionAuthorization(params.input.authorization),
        testTarget: params.provenanceBase.testTarget,
        provenance: makeProjectTestProvenance(params.provenanceBase, "unverified", [
          UNVERIFIED_TARGET_LIMITATION,
        ]),
      },
    );
  }
  if (!isValidExecutionAuthorization(params.input.authorization)) {
    return buildStaticProjectTestReport(
      "needs_approval",
      "EXECUTION_AUTHORIZATION_REQUIRED",
      `Execution approval required before running project test command ('${resolution.spec.runnerLabel}'). Pass --allow-exec or provide explicit ExecutionAuthorization.`,
      Date.now() - params.startedAt,
      {
        scriptPresent: true,
        testScript: resolution.spec.runnerLabel,
        testTarget: params.provenanceBase.testTarget,
        provenance: makeProjectTestProvenance(params.provenanceBase, "unverified", [
          UNVERIFIED_TARGET_LIMITATION,
        ]),
      },
    );
  }
  return resolution.spec;
}

export async function runProjectTestGate(
  input: ProjectTestGateInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  const boundaryResult = createWorkspaceBoundary(input.workspacePath);
  if (!boundaryResult.ok) {
    return buildStaticProjectTestReport(
      "inconclusive",
      "WORKSPACE_BOUNDARY_ERROR",
      `Workspace boundary validation failed [${boundaryResult.error.code}]: ${boundaryResult.error.message}`,
      Date.now() - startedAt,
    );
  }

  const projectRootResult = resolveProjectRoot(
    boundaryResult.value.canonicalRoot,
    input.projectRootPath ?? ".",
  );
  if (!projectRootResult.ok) {
    return buildStaticProjectTestReport(
      "inconclusive",
      "WORKSPACE_BOUNDARY_ERROR",
      `Project root boundary validation failed [${projectRootResult.error.code}]: ${projectRootResult.error.message}`,
      Date.now() - startedAt,
    );
  }

  const sanitizeRoots = [projectRootResult.value, boundaryResult.value.canonicalRoot];
  const provenanceBase = buildProvenanceBase(boundaryResult.value.canonicalRoot, input);
  const guardResult = evaluatePreExecutionTargetGuards({
    passEnvKeys: input.passEnvKeys ?? [],
    sanitizeRoots,
    provenanceBase,
    startedAt,
    ...(input.authorization !== undefined ? { authorization: input.authorization } : {}),
    ...(input.managedServiceOutcome !== undefined
      ? { managedServiceOutcome: input.managedServiceOutcome }
      : {}),
  });
  if (!Array.isArray(guardResult)) {
    return guardResult as VerificationGateReport;
  }

  const specOrReport = await resolveAndAuthorizeCommand({
    input,
    canonicalRoot: boundaryResult.value.canonicalRoot,
    projectRootAbs: projectRootResult.value,
    provenanceBase,
    startedAt,
  });
  if ("gateId" in specOrReport) {
    return specOrReport;
  }

  return executeAuthorizedTests({
    input,
    sanitizeRoots,
    spec: specOrReport,
    provenanceBase,
    validatedPassEnvKeys: guardResult,
    startedAt,
  });
}
