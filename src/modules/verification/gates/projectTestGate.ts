import path from "node:path";
import type { ProjectTestCommandSpec } from "../../../languages/contracts/public.js";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { getMinimalAllowedEnvKeys } from "../../../platform/process/envSanitizer.js";
import { runProcess } from "../../../platform/process/runProcess.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { isValidExecutionAuthorization } from "../domain/aggregateDecision.js";
import type {
  ExecutionAuthorization,
  GateReasonCode,
  GateStatus,
  ProjectTestEnvironmentFingerprint,
  ProjectTestGateDetails,
  VerificationGateReport,
  VerificationPolicy,
} from "../domain/verificationTypes.js";
import { createFallbackDetails } from "../gateFallbacks.js";
import type {
  ControlledProcessError,
  ControlledProcessResult,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
} from "../ports.js";

export interface ProjectTestGateInput {
  readonly workspacePath: string;
  readonly projectRootPath?: ProjectRootPath;
  readonly testCommandResolver: ProjectTestCommandResolverPort;
  readonly policy: VerificationPolicy["projectTests"];
  readonly authorization?: ExecutionAuthorization;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly processRunner?: ProcessRunnerPort;
}

const DEFAULT_PROCESS_RUNNER: ProcessRunnerPort = { run: (options) => runProcess(options) };

function sanitizeOutputRoots(text: string, roots: readonly string[], maxChars: number): string {
  let sanitized = text;
  for (const root of roots) {
    if (root.length === 0) continue;
    const posixRoot = root.split(path.sep).join("/");
    sanitized = sanitized.split(root).join("<workspace>");
    if (posixRoot !== root) sanitized = sanitized.split(posixRoot).join("<workspace>");
  }
  const limit = Math.max(0, maxChars);
  return sanitized.length <= limit ? sanitized : `${sanitized.slice(0, limit)}\n...[truncated]`;
}

function makeDetails(overrides: Partial<ProjectTestGateDetails>): ProjectTestGateDetails {
  return { ...(createFallbackDetails("project_tests") as ProjectTestGateDetails), ...overrides };
}

function buildStaticReport(
  status: GateStatus,
  reasonCode: GateReasonCode,
  summary: string,
  durationMs: number,
  detailOverrides: Partial<ProjectTestGateDetails> = {},
): VerificationGateReport {
  return { gateId: "project_tests", status, reasonCode, summary, durationMs, warnings: [], details: makeDetails(detailOverrides) };
}

function mapProcessErrorReport(
  error: ControlledProcessError,
  spec: ProjectTestCommandSpec,
  envFingerprint: ProjectTestEnvironmentFingerprint,
  durationMs: number,
): VerificationGateReport {
  const reasonCode: GateReasonCode =
    error.code === "ALREADY_ABORTED"
      ? "TEST_ABORTED"
      : error.code === "INVALID_ENV_OVERRIDE"
        ? "GATE_UNEXPECTED_ERROR"
        : "TEST_RUNNER_UNAVAILABLE";
  return buildStaticReport(
    "inconclusive",
    reasonCode,
    `Project tests could not be executed [${error.code}]: ${error.message}`,
    durationMs,
    {
      scriptPresent: true,
      testScript: spec.runnerLabel,
      authorized: true,
      commandDisplay: spec.display,
      terminationReason: error.code === "ALREADY_ABORTED" ? "aborted" : null,
      durationMs,
      environmentFingerprint: envFingerprint,
    },
  );
}

function classifyProcessOutcome(output: ControlledProcessResult): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
} {
  const ms = `${String(output.durationMs)}ms`;
  if (output.timedOut) {
    return { status: "failed", reasonCode: "TEST_TIMEOUT", summary: `Project tests timed out after ${ms} and the process tree was terminated.` };
  }
  if (output.aborted) {
    return { status: "inconclusive", reasonCode: "TEST_ABORTED", summary: `Project tests were aborted after ${ms}.` };
  }
  if (output.exitCode === 0) {
    return { status: "passed", reasonCode: "PASSED", summary: `Project tests passed (exit code 0 in ${ms}).` };
  }
  return { status: "failed", reasonCode: "TEST_EXIT_NON_ZERO", summary: `Project tests failed with exit code ${String(output.exitCode ?? "null")} in ${ms}.` };
}

function mergeGateEnvOverrides(
  specEnv: Readonly<Record<string, string>> | undefined,
  inputEnv: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const merged: Record<string, string> = {
    CI: "true",
    NO_COLOR: "1",
    ...(specEnv ?? {}),
    ...(inputEnv ?? {}),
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

async function executeAuthorizedTests(
  input: ProjectTestGateInput,
  sanitizeRoots: readonly string[],
  spec: ProjectTestCommandSpec,
  startedAt: number,
): Promise<VerificationGateReport> {
  const mergedEnvOverrides = mergeGateEnvOverrides(spec.envOverrides, input.envOverrides);
  const allowedEnvKeys = [
    ...new Set([...getMinimalAllowedEnvKeys(), ...(spec.extraAllowedEnvKeys ?? [])]),
  ];
  const envFingerprint: ProjectTestEnvironmentFingerprint = {
    platform: process.platform,
    nodeVersion: process.version,
    allowedEnvKeys,
    overrideEnvKeys: Object.keys(mergedEnvOverrides).sort(),
  };

  const runner = input.processRunner ?? DEFAULT_PROCESS_RUNNER;
  const runResult = await runner.run({
    command: spec.command,
    args: spec.args,
    cwd: spec.cwdAbs,
    timeoutMs: input.policy.timeoutMs,
    maxStdoutBytes: input.policy.maxStdoutBytes,
    maxStderrBytes: input.policy.maxStderrBytes,
    envOverrides: mergedEnvOverrides,
    ...(spec.extraAllowedEnvKeys !== undefined ? { extraAllowedEnvKeys: spec.extraAllowedEnvKeys } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });

  const elapsed = Date.now() - startedAt;
  if (!runResult.ok) {
    return mapProcessErrorReport(runResult.error, spec, envFingerprint, elapsed);
  }

  const output = runResult.value;
  const outcome = classifyProcessOutcome(output);
  return {
    gateId: "project_tests",
    status: outcome.status,
    reasonCode: outcome.reasonCode,
    summary: outcome.summary,
    durationMs: elapsed,
    warnings: output.outputTruncated
      ? ["Subprocess output exceeded configured byte cap and was truncated."]
      : [],
    details: makeDetails({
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
      stdoutSummary: sanitizeOutputRoots(output.stdout, sanitizeRoots, input.policy.summaryMaxChars),
      stderrSummary: sanitizeOutputRoots(output.stderr, sanitizeRoots, input.policy.summaryMaxChars),
      environmentFingerprint: envFingerprint,
    }),
  };
}

export async function runProjectTestGate(
  input: ProjectTestGateInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  const boundaryResult = createWorkspaceBoundary(input.workspacePath);
  if (!boundaryResult.ok) {
    return buildStaticReport(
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
    return buildStaticReport(
      "inconclusive",
      "WORKSPACE_BOUNDARY_ERROR",
      `Project root boundary validation failed [${projectRootResult.error.code}]: ${projectRootResult.error.message}`,
      Date.now() - startedAt,
    );
  }

  const resolution = await input.testCommandResolver({
    workspaceRootAbs: boundaryResult.value.canonicalRoot,
    projectRootAbs: projectRootResult.value,
  });
  if (resolution.kind !== "command") {
    return buildStaticReport(
      resolution.kind === "skipped" ? "skipped" : "inconclusive",
      resolution.reasonCode,
      resolution.message,
      Date.now() - startedAt,
      {
        scriptPresent: resolution.reasonCode === "TEST_RUNNER_UNAVAILABLE",
        authorized: isValidExecutionAuthorization(input.authorization),
      },
    );
  }

  if (!isValidExecutionAuthorization(input.authorization)) {
    return buildStaticReport(
      "needs_approval",
      "EXECUTION_AUTHORIZATION_REQUIRED",
      `Execution approval required before running project test command ('${resolution.spec.runnerLabel}'). Pass --allow-exec or provide explicit ExecutionAuthorization.`,
      Date.now() - startedAt,
      { scriptPresent: true, testScript: resolution.spec.runnerLabel },
    );
  }

  return executeAuthorizedTests(
    input,
    [projectRootResult.value, boundaryResult.value.canonicalRoot],
    resolution.spec,
    startedAt,
  );
}
