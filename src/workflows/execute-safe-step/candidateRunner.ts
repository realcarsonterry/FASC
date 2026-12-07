import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import type {
  ArchitectureFitnessProviderPort,
  ExecutionAuthorization as VerificationExecutionAuthorization,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
  VerificationPolicy,
  VerificationReport,
} from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { CleanupDiagnostic, EvidenceReceiptSummary } from "../evidence/index.js";
import {
  toUnifiedDiagnosticsSnapshot,
  toUnifiedFitnessSnapshot,
  toUnifiedPublicApiSnapshot,
} from "./analysisSnapshotAdapter.js";
import type { BaselineEvidence } from "./baselineCapture.js";
import type { PreparedChangeExecution, SafeRefactorReceiptPayload } from "./changeAdapter.js";
import type {
  ExecuteSafeRefactorPorts,
  SafeRefactorAnalysisSessionPort,
  SafeRefactorTransactionPort,
} from "./ports.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export const DEFAULT_DEPENDENCY_INSTALL_TIMEOUT_MS = 120_000;
const DEFAULT_INSTALL_MAX_OUTPUT_BYTES = 256 * 1024;

export interface RunCandidateInput {
  readonly transaction: SafeRefactorTransactionPort;
  readonly tsconfigPath: WorkspacePath;
  readonly execution: PreparedChangeExecution;
  readonly baseline: BaselineEvidence;
  readonly policy?: VerificationPolicy;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly executionAuthorization?: VerificationExecutionAuthorization;
  readonly dependencyInstallTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

export type CandidateExecutionResult =
  | {
      readonly ok: true;
      readonly rawReceipt: SafeRefactorReceiptPayload;
      readonly evidenceReceipt: EvidenceReceiptSummary;
      readonly gateReport: VerificationReport;
    }
  | {
      readonly ok: false;
      readonly rawReceipt: SafeRefactorReceiptPayload | null;
      readonly evidenceReceipt: EvidenceReceiptSummary | null;
      readonly failure: SafeRefactorFailureDetail;
    };

async function runWorktreeDependencyInstall(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
): Promise<Result<void, SafeRefactorFailureDetail>> {
  const { installCommand, envOverrides } = input.transaction.dependencyContext;
  if (installCommand === null) {
    return ok(undefined);
  }
  if (ports.processRunner === undefined) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message:
        "Cannot execute 'explicit-install': no controlled process runner is configured for this workflow.",
    });
  }

  const runResult = await ports.processRunner.run({
    command: installCommand.command,
    args: installCommand.args,
    cwd: input.transaction.worktreePath,
    timeoutMs: input.dependencyInstallTimeoutMs ?? DEFAULT_DEPENDENCY_INSTALL_TIMEOUT_MS,
    maxStdoutBytes: DEFAULT_INSTALL_MAX_OUTPUT_BYTES,
    maxStderrBytes: DEFAULT_INSTALL_MAX_OUTPUT_BYTES,
    envOverrides: { CI: "true", NO_COLOR: "1", ...envOverrides },
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });

  if (!runResult.ok) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install failed [${runResult.error.code}]: ${runResult.error.message}`,
    });
  }

  const output = runResult.value;
  if (output.timedOut) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install timed out after ${String(output.durationMs)}ms.`,
    });
  }
  if (output.aborted) {
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install was aborted after ${String(output.durationMs)}ms.`,
    });
  }
  if (output.exitCode !== 0) {
    const firstLine = (output.stderr.trim() || output.stdout.trim()).split(/\r?\n/)[0]?.slice(0, 200) ?? "";
    const detail = firstLine.length > 0 ? `: ${firstLine}` : "";
    return err({
      code: "WORKTREE_DEPENDENCY_INSTALL_FAILED",
      message: `Worktree dependency install exited with code ${String(output.exitCode ?? "null")}${detail}`,
    });
  }

  return ok(undefined);
}

function buildEffectiveVerificationPolicy(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
): VerificationPolicy {
  const basePolicy =
    input.execution.step.verificationPolicyOverride ??
    input.policy ??
    DEFAULT_REFACTOR_VERIFICATION_POLICY;
  const fitnessContext = input.execution.step.fitnessContext;
  const syntaxSupport = ports.syntaxSupport;
  const isTestFilePath =
    basePolicy.architectureFitness.isTestFilePath ??
    (syntaxSupport !== undefined
      ? (filePath: WorkspacePath) => syntaxSupport.isTestFilePath(filePath, ".")
      : undefined);
  return {
    ...basePolicy,
    architectureFitness: {
      ...basePolicy.architectureFitness,
      touchedFiles: input.execution.step.affectedFiles,
      requireCycleReduction:
        basePolicy.architectureFitness.requireCycleReduction ||
        fitnessContext?.patchIntent === "break_cycle",
      ...(isTestFilePath !== undefined ? { isTestFilePath } : {}),
      ...(fitnessContext?.mode !== undefined ? { mode: fitnessContext.mode } : {}),
      ...(fitnessContext?.patchIntent !== undefined
        ? { patchIntent: fitnessContext.patchIntent }
        : {}),
    },
  };
}

async function verifyWithCandidateSession(
  ports: ExecuteSafeRefactorPorts,
  candidateSession: SafeRefactorAnalysisSessionPort,
  input: RunCandidateInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<VerificationReport> {
  try {
    const typeDiagnosticsProvider: TypeDiagnosticsProviderPort = {
      collectBaseline: () => ok(toUnifiedDiagnosticsSnapshot(input.baseline.diagnostics)),
      collectCandidate: () =>
        ok(toUnifiedDiagnosticsSnapshot(candidateSession.collectTypeDiagnostics())),
    };

    const publicApiProvider: PublicApiProviderPort = {
      captureBaseline: () =>
        input.baseline.publicApi.ok
          ? ok(toUnifiedPublicApiSnapshot(input.baseline.publicApi.value))
          : input.baseline.publicApi,
      captureCandidate: () => {
        const res =
          input.publicApiEntryFiles !== undefined
            ? candidateSession.capturePublicApi({ entryFiles: input.publicApiEntryFiles })
            : candidateSession.capturePublicApi();
        return res.ok ? ok(toUnifiedPublicApiSnapshot(res.value)) : res;
      },
    };

    const architectureFitnessProvider: ArchitectureFitnessProviderPort = {
      captureBaseline: () => ok(toUnifiedFitnessSnapshot(input.baseline.architectureFitness)),
      captureCandidate: () =>
        ok(toUnifiedFitnessSnapshot(candidateSession.captureArchitectureFitness())),
    };

    const effectivePolicy = buildEffectiveVerificationPolicy(ports, input);
    const additionalLimitations = [
      ...input.transaction.dependencyContext.limitations,
      ...(input.execution.step.extraLimitations ?? []),
    ];

    return await ports.runVerificationPipeline({
      workspacePath: input.transaction.worktreePath,
      policy: effectivePolicy,
      typeDiagnosticsProvider,
      publicApiProvider,
      architectureFitnessProvider,
      envOverrides: input.transaction.dependencyContext.envOverrides,
      additionalLimitations,
      ...(ports.testCommandResolver !== undefined
        ? { testCommandResolver: ports.testCommandResolver }
        : {}),
      ...(input.executionAuthorization !== undefined
        ? { authorization: input.executionAuthorization }
        : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      ...(ports.processRunner !== undefined ? { processRunner: ports.processRunner } : {}),
    });
  } finally {
    // Hard ordering guarantee: candidate AST resources MUST be disposed before worktree commit/rollback.
    try {
      candidateSession.dispose();
    } catch (disposeError: unknown) {
      const detail =
        disposeError instanceof Error ? disposeError.message : "Unknown candidate dispose error.";
      cleanupDiagnostics.push({
        stage: "candidate_session_dispose",
        severity: "error",
        message: `Candidate TS project dispose failed: ${detail}`,
      });
    }
  }
}

export async function runCandidateInWorktree(
  ports: ExecuteSafeRefactorPorts,
  input: RunCandidateInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<CandidateExecutionResult> {
  // Strictly advance M3 state machine (prepared -> executing) before mutating the worktree.
  input.transaction.markExecuting();

  const installResult = await runWorktreeDependencyInstall(ports, input);
  if (!installResult.ok) {
    return {
      ok: false,
      rawReceipt: null,
      evidenceReceipt: null,
      failure: installResult.error,
    };
  }

  const lookupRoots = input.transaction.dependencyContext.readonlyDependencyLookupRoots;
  const applyResult = await input.execution.applyInWorktree(
    input.transaction.worktreePath,
    lookupRoots.length > 0 ? { readonlyDependencyLookupRoots: lookupRoots } : undefined,
  );
  if (!applyResult.ok) {
    return {
      ok: false,
      rawReceipt: null,
      evidenceReceipt: null,
      failure: applyResult.error,
    };
  }

  const { rawReceipt, evidenceReceipt } = applyResult.value;
  // Open a brand-new isolated TS Project on the candidate worktree; never reuse main workspace Project.
  const openedCandidate = ports.openAnalysisSession({
    targetPath: input.transaction.worktreePath,
    tsconfigPath: input.tsconfigPath,
    ...(lookupRoots.length > 0 ? { readonlyDependencyLookupRoots: lookupRoots } : {}),
  });
  if (!openedCandidate.ok) {
    return {
      ok: false,
      rawReceipt,
      evidenceReceipt,
      failure: {
        code: openedCandidate.error.code,
        message: openedCandidate.error.message,
      },
    };
  }

  const gateReport = await verifyWithCandidateSession(
    ports,
    openedCandidate.value,
    input,
    cleanupDiagnostics,
  );
  return { ok: true, rawReceipt, evidenceReceipt, gateReport };
}
