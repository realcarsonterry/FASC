import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { getMinimalAllowedEnvKeys } from "../../../platform/process/envSanitizer.js";
import { runProcess } from "../../../platform/process/runProcess.js";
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
import type {
  ControlledProcessError,
  ControlledProcessResult,
  ProcessRunnerPort,
} from "../ports.js";
import {
  inspectPackageTestScript,
  resolveDefaultNpmCommand,
  sanitizeWorkspaceOutput,
} from "./projectTestScriptInspector.js";
import type { NpmCommandSpec } from "./projectTestScriptInspector.js";

export type { NpmCommandSpec } from "./projectTestScriptInspector.js";
export { resolveDefaultNpmCommand } from "./projectTestScriptInspector.js";

export interface ProjectTestGateInput {
  readonly workspacePath: string;
  readonly policy: VerificationPolicy["projectTests"];
  readonly authorization?: ExecutionAuthorization;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly processRunner?: ProcessRunnerPort;
  readonly resolveNpmCommand?: () => NpmCommandSpec | null;
}

const DEFAULT_PROCESS_RUNNER: ProcessRunnerPort = {
  run: (options) => runProcess(options),
};

function buildStaticReport(params: {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly scriptPresent: boolean;
  readonly testScript: string | null;
  readonly authorized: boolean;
  readonly durationMs: number;
  readonly warnings?: readonly string[];
}): VerificationGateReport {
  const details: ProjectTestGateDetails = {
    kind: "project_tests",
    scriptPresent: params.scriptPresent,
    testScript: params.testScript,
    authorized: params.authorized,
    commandDisplay: null,
    exitCode: null,
    signal: null,
    terminationReason: null,
    timedOut: false,
    durationMs: null,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutSummary: "",
    stderrSummary: "",
    environmentFingerprint: null,
  };
  return {
    gateId: "project_tests",
    status: params.status,
    reasonCode: params.reasonCode,
    summary: params.summary,
    durationMs: params.durationMs,
    warnings: params.warnings ?? [],
    details,
  };
}

function mapProcessErrorReport(
  error: ControlledProcessError,
  testScript: string,
  commandDisplay: string,
  envFingerprint: ProjectTestEnvironmentFingerprint,
  durationMs: number,
): VerificationGateReport {
  const reasonCode: GateReasonCode =
    error.code === "ALREADY_ABORTED"
      ? "TEST_ABORTED"
      : error.code === "INVALID_ENV_OVERRIDE"
        ? "GATE_UNEXPECTED_ERROR"
        : "TEST_RUNNER_UNAVAILABLE";

  return {
    gateId: "project_tests",
    status: "inconclusive",
    reasonCode,
    summary: `Project tests could not be executed [${error.code}]: ${error.message}`,
    durationMs,
    warnings: [],
    details: {
      kind: "project_tests",
      scriptPresent: true,
      testScript,
      authorized: true,
      commandDisplay,
      exitCode: null,
      signal: null,
      terminationReason: error.code === "ALREADY_ABORTED" ? "aborted" : null,
      timedOut: false,
      durationMs,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutSummary: "",
      stderrSummary: "",
      environmentFingerprint: envFingerprint,
    },
  };
}

function classifyProcessOutcome(output: ControlledProcessResult): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
} {
  if (output.timedOut) {
    return {
      status: "failed",
      reasonCode: "TEST_TIMEOUT",
      summary: `Project tests timed out after ${String(output.durationMs)}ms and the process tree was terminated.`,
    };
  }
  if (output.aborted) {
    return {
      status: "inconclusive",
      reasonCode: "TEST_ABORTED",
      summary: `Project tests were aborted after ${String(output.durationMs)}ms.`,
    };
  }
  if (output.exitCode === 0) {
    return {
      status: "passed",
      reasonCode: "PASSED",
      summary: `Project tests passed (exit code 0 in ${String(output.durationMs)}ms).`,
    };
  }
  return {
    status: "failed",
    reasonCode: "TEST_EXIT_NON_ZERO",
    summary: `Project tests failed with exit code ${String(output.exitCode ?? "null")} in ${String(output.durationMs)}ms.`,
  };
}

function mapProcessOutputReport(params: {
  readonly output: ControlledProcessResult;
  readonly testScript: string;
  readonly commandDisplay: string;
  readonly canonicalRoot: string;
  readonly summaryMaxChars: number;
  readonly envFingerprint: ProjectTestEnvironmentFingerprint;
  readonly totalDurationMs: number;
}): VerificationGateReport {
  const { output } = params;
  const outcome = classifyProcessOutcome(output);
  const warnings = output.outputTruncated
    ? ["Subprocess output exceeded configured byte cap and was truncated."]
    : [];

  return {
    gateId: "project_tests",
    status: outcome.status,
    reasonCode: outcome.reasonCode,
    summary: outcome.summary,
    durationMs: params.totalDurationMs,
    warnings,
    details: {
      kind: "project_tests",
      scriptPresent: true,
      testScript: params.testScript,
      authorized: true,
      commandDisplay: params.commandDisplay,
      exitCode: output.exitCode,
      signal: output.signal,
      terminationReason: output.terminationReason,
      timedOut: output.timedOut,
      durationMs: output.durationMs,
      stdoutTruncated: output.stdoutTruncated,
      stderrTruncated: output.stderrTruncated,
      stdoutSummary: sanitizeWorkspaceOutput(output.stdout, params.canonicalRoot, params.summaryMaxChars),
      stderrSummary: sanitizeWorkspaceOutput(output.stderr, params.canonicalRoot, params.summaryMaxChars),
      environmentFingerprint: params.envFingerprint,
    },
  };
}

async function executeAuthorizedTests(params: {
  readonly input: ProjectTestGateInput;
  readonly canonicalRoot: string;
  readonly testScript: string;
  readonly npmSpec: NpmCommandSpec;
  readonly startedAt: number;
}): Promise<VerificationGateReport> {
  const mergedEnvOverrides: Record<string, string> = {
    CI: "true",
    NO_COLOR: "1",
    ...(params.input.envOverrides ?? {}),
  };
  const envFingerprint: ProjectTestEnvironmentFingerprint = {
    platform: process.platform,
    nodeVersion: process.version,
    allowedEnvKeys: [...getMinimalAllowedEnvKeys()],
    overrideEnvKeys: Object.keys(mergedEnvOverrides).sort(),
  };

  const runner = params.input.processRunner ?? DEFAULT_PROCESS_RUNNER;
  const runResult = await runner.run({
    command: params.npmSpec.command,
    args: params.npmSpec.args,
    cwd: params.canonicalRoot,
    timeoutMs: params.input.policy.timeoutMs,
    maxStdoutBytes: params.input.policy.maxStdoutBytes,
    maxStderrBytes: params.input.policy.maxStderrBytes,
    envOverrides: mergedEnvOverrides,
    ...(params.input.signal !== undefined ? { signal: params.input.signal } : {}),
  });

  const elapsed = Date.now() - params.startedAt;
  if (!runResult.ok) {
    return mapProcessErrorReport(
      runResult.error,
      params.testScript,
      params.npmSpec.display,
      envFingerprint,
      elapsed,
    );
  }

  return mapProcessOutputReport({
    output: runResult.value,
    testScript: params.testScript,
    commandDisplay: params.npmSpec.display,
    canonicalRoot: params.canonicalRoot,
    summaryMaxChars: params.input.policy.summaryMaxChars,
    envFingerprint,
    totalDurationMs: elapsed,
  });
}

type WorkspaceScriptResolution =
  | { readonly ok: true; readonly canonicalRoot: string; readonly script: string }
  | { readonly ok: false; readonly report: VerificationGateReport };

function resolveWorkspaceTestScript(
  workspacePath: string,
  startedAt: number,
): WorkspaceScriptResolution {
  const boundaryResult = createWorkspaceBoundary(workspacePath);
  if (!boundaryResult.ok) {
    return {
      ok: false,
      report: buildStaticReport({
        status: "inconclusive",
        reasonCode: "WORKSPACE_BOUNDARY_ERROR",
        summary: `Workspace boundary validation failed [${boundaryResult.error.code}]: ${boundaryResult.error.message}`,
        scriptPresent: false,
        testScript: null,
        authorized: false,
        durationMs: Date.now() - startedAt,
      }),
    };
  }

  const boundary = boundaryResult.value;
  const pkgResolved = boundary.resolveInside("package.json");
  if (!pkgResolved.ok) {
    return {
      ok: false,
      report: buildStaticReport({
        status: "inconclusive",
        reasonCode: "WORKSPACE_BOUNDARY_ERROR",
        summary: `package.json boundary check failed [${pkgResolved.error.code}]: ${pkgResolved.error.message}`,
        scriptPresent: false,
        testScript: null,
        authorized: false,
        durationMs: Date.now() - startedAt,
      }),
    };
  }

  const inspection = inspectPackageTestScript(boundary.canonicalRoot, pkgResolved.value.absolutePath);
  if (inspection.kind !== "script") {
    return {
      ok: false,
      report: buildStaticReport({
        status: inspection.kind === "skipped" ? "skipped" : "inconclusive",
        reasonCode: inspection.reasonCode,
        summary: inspection.message,
        scriptPresent: false,
        testScript: null,
        authorized: false,
        durationMs: Date.now() - startedAt,
      }),
    };
  }

  return { ok: true, canonicalRoot: boundary.canonicalRoot, script: inspection.script };
}

export async function runProjectTestGate(
  input: ProjectTestGateInput,
): Promise<VerificationGateReport> {
  const startedAt = Date.now();
  const scriptResolution = resolveWorkspaceTestScript(input.workspacePath, startedAt);
  if (!scriptResolution.ok) {
    return scriptResolution.report;
  }

  if (!isValidExecutionAuthorization(input.authorization)) {
    return buildStaticReport({
      status: "needs_approval",
      reasonCode: "EXECUTION_AUTHORIZATION_REQUIRED",
      summary: `Execution approval required before running target project test script ('${scriptResolution.script}'). Pass --allow-exec or provide explicit ExecutionAuthorization.`,
      scriptPresent: true,
      testScript: scriptResolution.script,
      authorized: false,
      durationMs: Date.now() - startedAt,
    });
  }

  const npmSpec = (input.resolveNpmCommand ?? resolveDefaultNpmCommand)();
  if (npmSpec === null) {
    return buildStaticReport({
      status: "inconclusive",
      reasonCode: "TEST_RUNNER_UNAVAILABLE",
      summary: "Could not locate npm-cli.js or a safe npm executable to run project tests without a shell.",
      scriptPresent: true,
      testScript: scriptResolution.script,
      authorized: true,
      durationMs: Date.now() - startedAt,
    });
  }

  return executeAuthorizedTests({
    input,
    canonicalRoot: scriptResolution.canonicalRoot,
    testScript: scriptResolution.script,
    npmSpec,
    startedAt,
  });
}
