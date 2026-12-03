import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import type {
  ExecutionAuthorization as VerificationExecutionAuthorization,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
  VerificationPolicy,
  VerificationReport,
} from "../../modules/verification/public.js";
import { ok } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { CleanupDiagnostic, EvidenceReceiptSummary } from "../evidence/index.js";
import type { BaselineEvidence } from "./baselineCapture.js";
import type { PreparedChangeExecution, SafeRefactorReceiptPayload } from "./changeAdapter.js";
import type {
  ExecuteSafeRefactorPorts,
  SafeRefactorAnalysisSessionPort,
  SafeRefactorTransactionPort,
} from "./ports.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export interface RunCandidateInput {
  readonly transaction: SafeRefactorTransactionPort;
  readonly tsconfigPath: WorkspacePath;
  readonly execution: PreparedChangeExecution;
  readonly baseline: BaselineEvidence;
  readonly policy?: VerificationPolicy;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly executionAuthorization?: VerificationExecutionAuthorization;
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

async function verifyWithCandidateSession(
  ports: ExecuteSafeRefactorPorts,
  candidateSession: SafeRefactorAnalysisSessionPort,
  input: RunCandidateInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<VerificationReport> {
  try {
    const typeDiagnosticsProvider: TypeDiagnosticsProviderPort = {
      collectBaseline: () => ok(input.baseline.diagnostics),
      collectCandidate: () => ok(candidateSession.collectTypeDiagnostics()),
    };

    const publicApiProvider: PublicApiProviderPort = {
      captureBaseline: () => input.baseline.publicApi,
      captureCandidate: () =>
        input.publicApiEntryFiles !== undefined
          ? candidateSession.capturePublicApi({ entryFiles: input.publicApiEntryFiles })
          : candidateSession.capturePublicApi(),
    };

    return await ports.runVerificationPipeline({
      workspacePath: input.transaction.worktreePath,
      policy: input.policy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY,
      typeDiagnosticsProvider,
      publicApiProvider,
      envOverrides: input.transaction.dependencyContext.envOverrides,
      additionalLimitations: input.transaction.dependencyContext.limitations,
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

  const applyResult = input.execution.applyInWorktree(input.transaction.worktreePath);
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
