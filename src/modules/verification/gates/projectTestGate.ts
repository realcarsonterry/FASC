import path from "node:path";
import type { ProjectTestCommandSpec } from "../../../languages/contracts/public.js";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { getMinimalAllowedEnvKeys } from "../../../platform/process/envSanitizer.js";
import { runProcess } from "../../../platform/process/runProcess.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { isValidExecutionAuthorization } from "../domain/aggregateDecision.js";
import type {
  CandidateDriftCheckResult,
  ManagedServicePreparationOutcome,
  TestTarget,
  VerificationTargetBinding,
} from "../domain/testTargetTypes.js";
import type {
  ExecutionAuthorization,
  GateReasonCode,
  GateStatus,
  ProjectTestEnvironmentFingerprint,
  VerificationGateReport,
  VerificationPolicy,
} from "../domain/verificationTypes.js";
import type {
  CandidateDriftTrackerPort,
  ControlledProcessResult,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
} from "../ports.js";
import {
  SELF_CONTAINED_PROVENANCE_LIMITATION,
  UNVERIFIED_TARGET_LIMITATION,
  computePolicyFingerprint,
  evaluateManagedServicePostTestProof,
  formatDriftFailureSummary,
  readPassEnvValuesForRedaction,
  resolveCandidateFingerprint,
  resolveToolchainFingerprint,
  sanitizeOutputAndSecrets,
} from "./projectTestProvenance.js";
import {
  buildStaticProjectTestReport,
  classifyProcessOutcome,
  evaluatePreExecutionTargetGuards,
  makeProjectTestDetails,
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

function mergeGateEnvOverrides(
  specEnv: Readonly<Record<string, string>> | undefined,
  inputEnv: Readonly<Record<string, string>> | undefined,
  managedEnv: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const merged: Record<string, string> = {
    CI: "true",
    NO_COLOR: "1",
    ...(specEnv ?? {}),
    ...(inputEnv ?? {}),
    ...(managedEnv ?? {}),
  };
  const specPy = specEnv?.PYTHONPATH?.trim() ?? "";
  const inputPy = inputEnv?.PYTHONPATH?.trim() ?? "";
  if (specPy.length > 0 && inputPy.length > 0) {
    const combined = [...specPy.split(path.delimiter), ...inputPy.split(path.delimiter)]
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    merged.PYTHONPATH = [...new Set(combined)].join(path.delimiter);
  }
  return merged;
}

function evaluateFinalTestOutcome(params: {
  readonly output: ControlledProcessResult;
  readonly driftResult: CandidateDriftCheckResult | null;
  readonly managedReady: Extract<ManagedServicePreparationOutcome, { readonly status: "ready" }> | undefined;
  readonly expectedCandidateFingerprint: string;
}): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly targetBinding: VerificationTargetBinding;
  readonly limitations: readonly string[];
} {
  const baseOutcome = classifyProcessOutcome(params.output);
  if (params.driftResult !== null && params.driftResult.drifted) {
    return {
      status: "failed",
      reasonCode: "CANDIDATE_DRIFT",
      summary: formatDriftFailureSummary(params.driftResult),
      targetBinding: "unverified",
      limitations: [UNVERIFIED_TARGET_LIMITATION],
    };
  }
  if (params.managedReady !== undefined) {
    return evaluateManagedServicePostTestProof({
      managedOutcome: params.managedReady,
      expectedCandidateFingerprint: params.expectedCandidateFingerprint,
      baseOutcome,
    });
  }
  return {
    ...baseOutcome,
    targetBinding: "local",
    limitations: [SELF_CONTAINED_PROVENANCE_LIMITATION],
  };
}

function buildExecutedTestReport(params: {
  readonly input: ProjectTestGateInput;
  readonly spec: ProjectTestCommandSpec;
  readonly output: ControlledProcessResult;
  readonly finalOutcome: ReturnType<typeof evaluateFinalTestOutcome>;
  readonly envFingerprint: ProjectTestEnvironmentFingerprint;
  readonly provenanceBase: ResolvedProvenanceBase;
  readonly sanitizeRoots: readonly string[];
  readonly secretValues: readonly string[];
  readonly elapsed: number;
}): VerificationGateReport {
  const { input, spec, output, finalOutcome, sanitizeRoots, secretValues } = params;
  return {
    gateId: "project_tests",
    status: finalOutcome.status,
    reasonCode: finalOutcome.reasonCode,
    summary: sanitizeOutputAndSecrets(finalOutcome.summary, sanitizeRoots, secretValues, 2_000),
    durationMs: params.elapsed,
    warnings: output.outputTruncated
      ? ["Subprocess output exceeded configured byte cap and was truncated."]
      : [],
    details: makeProjectTestDetails({
      scriptPresent: true,
      testScript: spec.runnerLabel,
      authorized: true,
      commandDisplay: spec.display,
      exitCode: output.exitCode,
      signal: output.signal,
      terminationReason: output.terminationReason,
      timedOut: output.timedOut,
      durationMs: output.durationMs,
      stdoutTruncated: output.stdoutTruncated,
      stderrTruncated: output.stderrTruncated,
      stdoutSummary: sanitizeOutputAndSecrets(output.stdout, sanitizeRoots, secretValues, input.policy.summaryMaxChars),
      stderrSummary: sanitizeOutputAndSecrets(output.stderr, sanitizeRoots, secretValues, input.policy.summaryMaxChars),
      environmentFingerprint: params.envFingerprint,
      testTarget: params.provenanceBase.testTarget,
      provenance: makeProjectTestProvenance(
        params.provenanceBase,
        finalOutcome.targetBinding,
        finalOutcome.limitations,
      ),
    }),
  };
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
  const envFingerprint: ProjectTestEnvironmentFingerprint = {
    platform: process.platform,
    nodeVersion: process.version,
    allowedEnvKeys: [...new Set([...getMinimalAllowedEnvKeys(), ...extraAllowedKeys])],
    overrideEnvKeys: Object.keys(mergedEnvOverrides).sort(),
    ...(validatedPassEnvKeys.length > 0 ? { passedEnvKeys: validatedPassEnvKeys } : {}),
  };
  const secretValues = readPassEnvValuesForRedaction(validatedPassEnvKeys);

  if (input.candidateDriftTracker !== undefined) {
    await input.candidateDriftTracker.captureBeforeTests();
  }

  const runner = input.processRunner ?? DEFAULT_PROCESS_RUNNER;
  const runResult = await runner.run({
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

  const elapsed = Date.now() - startedAt;
  if (!runResult.ok) {
    return mapProcessErrorReport(runResult.error, spec, envFingerprint, provenanceBase, elapsed);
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
    input,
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

  const provenanceBase = buildProvenanceBase(boundaryResult.value.canonicalRoot, input);
  const guardResult = evaluatePreExecutionTargetGuards({
    passEnvKeys: input.passEnvKeys ?? [],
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
    sanitizeRoots: [projectRootResult.value, boundaryResult.value.canonicalRoot],
    spec: specOrReport,
    provenanceBase,
    validatedPassEnvKeys: guardResult,
    startedAt,
  });
}
