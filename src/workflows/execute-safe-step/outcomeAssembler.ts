import type { TransformPlan, TransformReceipt } from "../../modules/refactoring/public.js";
import type { ManualRecoveryInfo } from "../../modules/sandbox/public.js";
import type { VerificationReport } from "../../modules/verification/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import type {
  ApprovalVerificationSummary,
  RefactorEvidenceRecord,
} from "../evidence/index.js";
import { saveEvidenceSafely } from "./evidenceRecorder.js";
import type { ExecutionContextMeta } from "./evidenceRecorder.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type { TransactionFinalizationResult } from "./transactionFinalizer.js";
import type {
  SafeRefactorBlockedOutcome,
  SafeRefactorDryRunOutcome,
  SafeRefactorFailedOutcome,
  SafeRefactorFailureDetail,
  SafeRefactorOutcome,
} from "./types.js";

export type { ExecutionContextMeta } from "./evidenceRecorder.js";

export interface TransactionOutcomeParams {
  readonly workspace: WorkspaceDescriptor;
  readonly baseSha: string;
  readonly worktreePath: string;
  readonly plan: TransformPlan;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly receipt: TransformReceipt | null;
  readonly gateReport: VerificationReport | null;
  readonly finalization: TransactionFinalizationResult;
  readonly limitations: readonly string[];
}

const EMPTY_TX_EVIDENCE_FIELDS = {
  baseSha: null,
  mergedCommitSha: null,
  receipt: null,
  gateReport: null,
  transactionState: null,
  manualRecovery: null,
} as const;

function extractFinalizationFields(finalization: TransactionFinalizationResult): {
  readonly mergedCommitSha: string | null;
  readonly manualRecovery: ManualRecoveryInfo | null;
  readonly failure: SafeRefactorFailureDetail | null;
} {
  switch (finalization.kind) {
    case "committed":
      return { mergedCommitSha: finalization.mergedCommitSha, manualRecovery: null, failure: null };
    case "committed_with_cleanup_warning":
      return {
        mergedCommitSha: finalization.mergedCommitSha,
        manualRecovery: finalization.manualRecovery,
        failure: null,
      };
    case "rolled_back":
      return { mergedCommitSha: null, manualRecovery: null, failure: finalization.failure };
    case "failed":
      return {
        mergedCommitSha: null,
        manualRecovery: finalization.manualRecovery,
        failure: finalization.failure,
      };
  }
}

function buildSharedOutcomeFields(
  saved: RefactorEvidenceRecord,
  workspace: WorkspaceDescriptor | null,
) {
  return {
    schemaVersion: "1.0" as const,
    evidenceId: saved.evidenceId,
    workspace,
    approvals: saved.approvalsEvaluated,
    cleanupDiagnostics: saved.cleanupDiagnostics,
    limitations: saved.limitations,
  };
}

function buildSanitizedFailure(
  saved: RefactorEvidenceRecord,
  failure: SafeRefactorFailureDetail | null,
): SafeRefactorFailureDetail {
  return {
    code: failure !== null ? failure.code : "UNEXPECTED_EXECUTION_ERROR",
    message: saved.error !== null ? saved.error.message : (failure?.message ?? "Safe refactor step failed."),
  };
}

function mapFailureOutcome(
  saved: RefactorEvidenceRecord,
  params: TransactionOutcomeParams,
  failure: SafeRefactorFailureDetail | null,
): SafeRefactorOutcome {
  const shared = {
    ...buildSharedOutcomeFields(saved, params.workspace),
    workspace: params.workspace,
    baseSha: params.baseSha,
    plan: params.plan,
    receipt: params.receipt,
    gateReport: saved.gateReport,
    transactionState: params.finalization.transactionState,
    reason: buildSanitizedFailure(saved, failure),
  };
  return params.finalization.kind === "rolled_back"
    ? { ...shared, status: "rolled_back" }
    : { ...shared, status: "failed", manualRecovery: saved.manualRecovery };
}

function mapFinalizationToOutcome(
  saved: RefactorEvidenceRecord,
  params: TransactionOutcomeParams,
  failure: SafeRefactorFailureDetail | null,
): SafeRefactorOutcome {
  const { finalization } = params;
  const committedBase = {
    ...buildSharedOutcomeFields(saved, params.workspace),
    workspace: params.workspace,
    baseSha: params.baseSha,
    plan: params.plan,
  };

  if (finalization.kind === "committed" && params.receipt !== null && saved.gateReport !== null) {
    return {
      ...committedBase,
      status: "committed",
      mergedCommitSha: finalization.mergedCommitSha,
      receipt: params.receipt,
      gateReport: saved.gateReport,
      transactionState: "committed",
    };
  }
  if (
    finalization.kind === "committed_with_cleanup_warning" &&
    params.receipt !== null &&
    saved.gateReport !== null &&
    saved.manualRecovery !== null
  ) {
    return {
      ...committedBase,
      status: "committed_with_cleanup_warning",
      mergedCommitSha: finalization.mergedCommitSha,
      receipt: params.receipt,
      gateReport: saved.gateReport,
      transactionState: "committed_with_cleanup_pending",
      manualRecovery: saved.manualRecovery,
    };
  }
  return mapFailureOutcome(saved, params, failure);
}

export function assembleBlockedOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: {
    readonly workspace: WorkspaceDescriptor | null;
    readonly plan: TransformPlan | null;
    readonly approvals: readonly ApprovalVerificationSummary[];
    readonly failure: SafeRefactorFailureDetail;
    readonly limitations: readonly string[];
  },
): SafeRefactorBlockedOutcome {
  const saved = saveEvidenceSafely(ports, {
    ...EMPTY_TX_EVIDENCE_FIELDS,
    meta,
    ...params,
    outcome: "blocked",
    error: params.failure,
    sanitizationContext: { workspaceRoot: meta.input.targetPath },
  });
  return {
    ...buildSharedOutcomeFields(saved, params.workspace),
    status: "blocked",
    plan: params.plan,
    reason: buildSanitizedFailure(saved, params.failure),
  };
}

export function assembleDryRunOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: {
    readonly workspace: WorkspaceDescriptor;
    readonly plan: TransformPlan;
    readonly approvals: readonly ApprovalVerificationSummary[];
    readonly limitations: readonly string[];
  },
): SafeRefactorDryRunOutcome {
  const baseSha =
    params.workspace.revision.kind === "git" ? params.workspace.revision.value : null;
  const saved = saveEvidenceSafely(ports, {
    ...EMPTY_TX_EVIDENCE_FIELDS,
    meta,
    ...params,
    baseSha,
    outcome: "dry_run_ready",
    error: null,
    sanitizationContext: { workspaceRoot: meta.input.targetPath },
  });
  return {
    ...buildSharedOutcomeFields(saved, params.workspace),
    workspace: params.workspace,
    status: "dry_run_ready",
    plan: params.plan,
  };
}

export function assembleBaselineFailedOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: {
    readonly workspace: WorkspaceDescriptor;
    readonly plan: TransformPlan;
    readonly approvals: readonly ApprovalVerificationSummary[];
    readonly failure: SafeRefactorFailureDetail;
    readonly limitations: readonly string[];
  },
): SafeRefactorFailedOutcome {
  const saved = saveEvidenceSafely(ports, {
    ...EMPTY_TX_EVIDENCE_FIELDS,
    meta,
    ...params,
    outcome: "failed",
    error: params.failure,
    sanitizationContext: { workspaceRoot: meta.input.targetPath },
  });
  return {
    ...buildSharedOutcomeFields(saved, params.workspace),
    ...EMPTY_TX_EVIDENCE_FIELDS,
    status: "failed",
    plan: params.plan,
    reason: buildSanitizedFailure(saved, params.failure),
  };
}

export function assembleTransactionOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: TransactionOutcomeParams,
): SafeRefactorOutcome {
  const extracted = extractFinalizationFields(params.finalization);
  const saved = saveEvidenceSafely(ports, {
    meta,
    workspace: params.workspace,
    baseSha: params.baseSha,
    mergedCommitSha: extracted.mergedCommitSha,
    plan: params.plan,
    approvals: params.approvals,
    receipt: params.receipt,
    gateReport: params.gateReport,
    transactionState: params.finalization.transactionState,
    manualRecovery: extracted.manualRecovery,
    outcome: params.finalization.kind,
    error: extracted.failure,
    limitations: params.limitations,
    sanitizationContext: {
      workspaceRoot: meta.input.targetPath,
      worktreePath: params.worktreePath,
    },
  });
  return mapFinalizationToOutcome(saved, params, extracted.failure);
}
