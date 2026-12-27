import type {
  CommitOutcome,
  CommitTransactionInput,
  ManualRecoveryInfo,
  SandboxTransactionState,
  SandboxTransactionStatus,
} from "../../modules/sandbox/public.js";
import type {
  VerificationDecision,
  VerificationReport,
} from "../../modules/verification/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { CleanupDiagnostic } from "../evidence/index.js";
import type { SafeRefactorTransactionPort } from "./ports.js";
import type { SafeRefactorErrorCode, SafeRefactorFailureDetail } from "./types.js";

export interface CommitMetadataInput extends Pick<CommitTransactionInput, "measuredFiles"> {
  readonly stagedPaths: readonly WorkspacePath[];
  readonly defaultCommitMessage: string;
  readonly commitMessage?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly signal?: AbortSignal;
  readonly requireTestScript?: boolean;
  readonly lockBehaviorTestRequirement?: string;
}

export type TransactionFinalizationResult =
  | { readonly kind: "committed"; readonly mergedCommitSha: string; readonly transactionState: "committed" }
  | {
      readonly kind: "committed_with_cleanup_warning";
      readonly mergedCommitSha: string;
      readonly transactionState: "committed_with_cleanup_pending";
      readonly manualRecovery: ManualRecoveryInfo;
    }
  | {
      readonly kind: "rolled_back";
      readonly transactionState: SandboxTransactionStatus;
      readonly failure: SafeRefactorFailureDetail;
    }
  | {
      readonly kind: "failed";
      readonly transactionState: SandboxTransactionStatus;
      readonly manualRecovery: ManualRecoveryInfo | null;
      readonly failure: SafeRefactorFailureDetail;
    };

function mapDecisionToErrorCode(decision: VerificationDecision): SafeRefactorErrorCode {
  switch (decision) {
    case "blocked":
      return "VERIFICATION_BLOCKED";
    case "requires_human_approval":
      return "VERIFICATION_REQUIRES_APPROVAL";
    case "inconclusive":
      return "VERIFICATION_INCONCLUSIVE";
    case "safe_to_commit":
      return "UNEXPECTED_EXECUTION_ERROR";
  }
}

function extractManualRecovery(state: SandboxTransactionState): ManualRecoveryInfo | null {
  if (state.status === "committed_with_cleanup_pending") {
    return state.manualRecovery;
  }
  return state.status === "failed" ? (state.manualRecovery ?? null) : null;
}

function checkAlreadyCommitted(
  state: SandboxTransactionState,
): TransactionFinalizationResult | null {
  if (state.status === "committed") {
    return { kind: "committed", mergedCommitSha: state.mergedCommitSha, transactionState: "committed" };
  }
  if (state.status === "committed_with_cleanup_pending") {
    return {
      kind: "committed_with_cleanup_warning",
      mergedCommitSha: state.mergedCommitSha,
      transactionState: "committed_with_cleanup_pending",
      manualRecovery: state.manualRecovery,
    };
  }
  return null;
}

async function rollbackPreservingPrimaryError(
  tx: SafeRefactorTransactionPort,
  primaryFailure: SafeRefactorFailureDetail,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<TransactionFinalizationResult> {
  const alreadyCommitted = checkAlreadyCommitted(tx.getState());
  if (alreadyCommitted !== null) {
    return alreadyCommitted;
  }

  try {
    const rollbackResult = await tx.rollback();
    if (!rollbackResult.ok) {
      cleanupDiagnostics.push({
        stage: "sandbox_rollback",
        severity: "error",
        message: `Sandbox rollback failed [${rollbackResult.error.code}]: ${rollbackResult.error.message}`,
      });
      const currentState = tx.getState();
      const errorRecovery =
        "recovery" in rollbackResult.error ? rollbackResult.error.recovery : undefined;
      return {
        kind: "failed",
        transactionState: currentState.status,
        manualRecovery: errorRecovery ?? extractManualRecovery(currentState),
        failure: primaryFailure,
      };
    }

    const rolledBackState = rollbackResult.value;
    if (rolledBackState.status === "rolled_back") {
      for (const warning of rolledBackState.cleanupWarnings) {
        cleanupDiagnostics.push({ stage: "sandbox_rollback", severity: "warning", message: warning });
      }
    }
    return { kind: "rolled_back", transactionState: rolledBackState.status, failure: primaryFailure };
  } catch (rollbackError: unknown) {
    const detail =
      rollbackError instanceof Error ? rollbackError.message : "Unknown rollback exception.";
    cleanupDiagnostics.push({
      stage: "sandbox_rollback",
      severity: "error",
      message: `Sandbox rollback threw unexpectedly: ${detail}`,
    });
    const currentState = tx.getState();
    return {
      kind: "failed",
      transactionState: currentState.status,
      manualRecovery: extractManualRecovery(currentState),
      failure: primaryFailure,
    };
  }
}

async function handleCommitOutcome(
  tx: SafeRefactorTransactionPort,
  outcome: CommitOutcome,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<TransactionFinalizationResult> {
  if (outcome.kind === "committed") {
    return {
      kind: "committed",
      mergedCommitSha: outcome.state.mergedCommitSha,
      transactionState: "committed",
    };
  }

  if (outcome.kind === "committed_with_cleanup_pending") {
    for (const cleanupErr of outcome.state.cleanupErrors) {
      cleanupDiagnostics.push({
        stage: "sandbox_commit_cleanup",
        severity: "warning",
        message: cleanupErr,
      });
    }
    return {
      kind: "committed_with_cleanup_warning",
      mergedCommitSha: outcome.state.mergedCommitSha,
      transactionState: "committed_with_cleanup_pending",
      manualRecovery: outcome.state.manualRecovery,
    };
  }

  return rollbackPreservingPrimaryError(
    tx,
    { code: "MERGE_CONFLICT", message: outcome.state.reason },
    cleanupDiagnostics,
  );
}

const DEFAULT_LOCK_BEHAVIOR_TEST_REQUIREMENT =
  "Mode 'lock_behavior' requires an executable project test runner; configure a test runner before locking behavior.";

function resolveVerificationFailure(
  gateReport: VerificationReport,
  requireTestScript: boolean | undefined,
  lockBehaviorTestRequirement: string | undefined,
): SafeRefactorFailureDetail {
  if (requireTestScript === true) {
    const testGate = gateReport.gates.find((gate) => gate.gateId === "project_tests");
    if (
      testGate !== undefined &&
      testGate.status === "skipped" &&
      (testGate.reasonCode === "NO_TEST_RUNNER" ||
        testGate.reasonCode === "DEFAULT_PLACEHOLDER" ||
        testGate.reasonCode === "TOOL_NOT_AVAILABLE")
    ) {
      return {
        code: "LOCK_BEHAVIOR_REQUIRES_TEST_SCRIPT",
        message: lockBehaviorTestRequirement ?? DEFAULT_LOCK_BEHAVIOR_TEST_REQUIREMENT,
      };
    }
  }
  const testGate = gateReport.gates.find((gate) => gate.gateId === "project_tests");
  if (
    testGate !== undefined &&
    testGate.status === "failed" &&
    (testGate.reasonCode === "CANDIDATE_DRIFT" || testGate.reasonCode === "TEST_TARGET_UNVERIFIED")
  ) {
    return {
      code: testGate.reasonCode,
      message: testGate.summary,
    };
  }
  return {
    code: mapDecisionToErrorCode(gateReport.decision),
    message: gateReport.decisionReason,
  };
}

export async function finalizeAfterVerification(
  tx: SafeRefactorTransactionPort,
  gateReport: VerificationReport,
  commitMeta: CommitMetadataInput,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<TransactionFinalizationResult> {
  if (gateReport.decision !== "safe_to_commit") {
    return rollbackPreservingPrimaryError(
      tx,
      resolveVerificationFailure(
        gateReport,
        commitMeta.requireTestScript,
        commitMeta.lockBehaviorTestRequirement,
      ),
      cleanupDiagnostics,
    );
  }

  tx.markVerified();
  const commitMessage =
    commitMeta.commitMessage !== undefined && commitMeta.commitMessage.trim().length > 0
      ? commitMeta.commitMessage.trim()
      : commitMeta.defaultCommitMessage;

  try {
    const commitResult = await tx.commit({
      stagedPaths: commitMeta.stagedPaths,
      ...(commitMeta.measuredFiles ? { measuredFiles: commitMeta.measuredFiles } : {}),
      commitMessage,
      ...(commitMeta.authorName !== undefined ? { authorName: commitMeta.authorName } : {}),
      ...(commitMeta.authorEmail !== undefined ? { authorEmail: commitMeta.authorEmail } : {}),
      ...(commitMeta.signal !== undefined ? { signal: commitMeta.signal } : {}),
    });

    if (!commitResult.ok) {
      return rollbackPreservingPrimaryError(
        tx,
        { code: commitResult.error.code, message: commitResult.error.message },
        cleanupDiagnostics,
      );
    }

    return handleCommitOutcome(tx, commitResult.value, cleanupDiagnostics);
  } catch (commitError: unknown) {
    const detail =
      commitError instanceof Error ? commitError.message : "Unexpected commit exception.";
    return rollbackPreservingPrimaryError(
      tx,
      { code: "UNEXPECTED_EXECUTION_ERROR", message: detail },
      cleanupDiagnostics,
    );
  }
}

export async function finalizeAfterExecutionFailure(
  tx: SafeRefactorTransactionPort,
  primaryFailure: SafeRefactorFailureDetail,
  cleanupDiagnostics: CleanupDiagnostic[],
): Promise<TransactionFinalizationResult> {
  return rollbackPreservingPrimaryError(tx, primaryFailure, cleanupDiagnostics);
}
