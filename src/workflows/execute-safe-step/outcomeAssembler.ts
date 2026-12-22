import type { ManualRecoveryInfo } from "../../modules/sandbox/public.js";
import type { VerificationReport } from "../../modules/verification/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import type {
  ApprovalVerificationSummary,
  EvidenceReceiptSummary,
  HumanApprovalRequest,
  RefactorEvidenceRecord,
} from "../evidence/index.js";
import type { PreparedChangeStep, SafeRefactorReceiptPayload } from "./changeAdapter.js";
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
  readonly step: PreparedChangeStep;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly rawReceipt: SafeRefactorReceiptPayload | null;
  readonly evidenceReceipt: EvidenceReceiptSummary | null;
  readonly gateReport: VerificationReport | null;
  readonly finalization: TransactionFinalizationResult;
  readonly limitations: readonly string[];
}

interface PreflightFailureOutcomeParams {
  readonly workspace: WorkspaceDescriptor | null;
  readonly step: PreparedChangeStep | null;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly approvalRequest?: HumanApprovalRequest;
  readonly failure: SafeRefactorFailureDetail;
  readonly limitations: readonly string[];
}

const EMPTY_TX_EVIDENCE_FIELDS = {
  baseSha: null,
  mergedCommitSha: null,
  evidenceReceipt: null,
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
      return { mergedCommitSha: finalization.mergedCommitSha, manualRecovery: finalization.manualRecovery, failure: null };
    case "rolled_back":
      return { mergedCommitSha: null, manualRecovery: null, failure: finalization.failure };
    case "failed":
      return { mergedCommitSha: null, manualRecovery: finalization.manualRecovery, failure: finalization.failure };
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
    message:
      saved.error !== null ? saved.error.message : (failure?.message ?? "Safe refactor step failed."),
  };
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
    plan: params.step.rawPlan,
  };

  if (finalization.kind === "committed" && params.rawReceipt !== null && saved.gateReport !== null) {
    return {
      ...committedBase,
      status: "committed",
      mergedCommitSha: finalization.mergedCommitSha,
      receipt: params.rawReceipt,
      gateReport: saved.gateReport,
      transactionState: "committed",
    };
  }
  if (
    finalization.kind === "committed_with_cleanup_warning" &&
    params.rawReceipt !== null &&
    saved.gateReport !== null &&
    saved.manualRecovery !== null
  ) {
    return {
      ...committedBase,
      status: "committed_with_cleanup_warning",
      mergedCommitSha: finalization.mergedCommitSha,
      receipt: params.rawReceipt,
      gateReport: saved.gateReport,
      transactionState: "committed_with_cleanup_pending",
      manualRecovery: saved.manualRecovery,
    };
  }

  const failureBase = {
    ...committedBase,
    receipt: params.rawReceipt,
    gateReport: saved.gateReport,
    transactionState: finalization.transactionState,
    reason: buildSanitizedFailure(saved, failure),
  };
  return finalization.kind === "rolled_back"
    ? { ...failureBase, status: "rolled_back" }
    : { ...failureBase, status: "failed", manualRecovery: saved.manualRecovery };
}

function buildSanitizationContext(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  worktreePath?: string,
) {
  const redactedValues =
    meta.input.passEnv !== undefined && meta.input.passEnv.length > 0
      ? ports.readPassEnvValuesForRedaction?.(meta.input.passEnv)
      : undefined;
  return {
    workspaceRoot: meta.input.targetPath,
    ...(worktreePath !== undefined ? { worktreePath } : {}),
    ...(redactedValues !== undefined && redactedValues.length > 0 ? { redactedValues } : {}),
  };
}

export async function assembleBlockedOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: PreflightFailureOutcomeParams,
): Promise<SafeRefactorBlockedOutcome> {
  const saved = await saveEvidenceSafely(ports, {
    ...EMPTY_TX_EVIDENCE_FIELDS,
    meta,
    ...params,
    outcome: "blocked",
    error: params.failure,
    sanitizationContext: buildSanitizationContext(ports, meta),
  });
  return {
    ...buildSharedOutcomeFields(saved, params.workspace),
    status: "blocked",
    plan: params.step !== null ? params.step.rawPlan : null,
    reason: buildSanitizedFailure(saved, params.failure),
    ...(saved.approvalRequest !== undefined ? { approvalRequest: saved.approvalRequest } : {}),
  };
}

export async function assembleDryRunOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: {
    readonly workspace: WorkspaceDescriptor;
    readonly step: PreparedChangeStep;
    readonly approvals: readonly ApprovalVerificationSummary[];
    readonly limitations: readonly string[];
  },
): Promise<SafeRefactorDryRunOutcome> {
  const baseSha = params.workspace.revision.kind === "git" ? params.workspace.revision.value : null;
  const saved = await saveEvidenceSafely(ports, {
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
    plan: params.step.rawPlan,
  };
}

export async function assembleBaselineFailedOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: PreflightFailureOutcomeParams,
): Promise<SafeRefactorFailedOutcome> {
  const saved = await saveEvidenceSafely(ports, {
    ...EMPTY_TX_EVIDENCE_FIELDS,
    meta,
    ...params,
    outcome: "failed",
    error: params.failure,
    sanitizationContext: { workspaceRoot: meta.input.targetPath },
  });
  return {
    ...buildSharedOutcomeFields(saved, params.workspace),
    baseSha: null,
    receipt: null,
    gateReport: null,
    transactionState: null,
    manualRecovery: null,
    status: "failed",
    plan: params.step !== null ? params.step.rawPlan : null,
    reason: buildSanitizedFailure(saved, params.failure),
  };
}

export async function assembleTransactionOutcome(
  ports: ExecuteSafeRefactorPorts,
  meta: ExecutionContextMeta,
  params: TransactionOutcomeParams,
): Promise<SafeRefactorOutcome> {
  const extracted = extractFinalizationFields(params.finalization);
  const saved = await saveEvidenceSafely(ports, {
    meta,
    workspace: params.workspace,
    baseSha: params.baseSha,
    mergedCommitSha: extracted.mergedCommitSha,
    step: params.step,
    approvals: params.approvals,
    evidenceReceipt: params.evidenceReceipt,
    gateReport: params.gateReport,
    transactionState: params.finalization.transactionState,
    manualRecovery: extracted.manualRecovery,
    outcome: params.finalization.kind,
    error: extracted.failure,
    limitations: params.limitations,
    sanitizationContext: buildSanitizationContext(ports, meta, params.worktreePath),
  });
  return mapFinalizationToOutcome(saved, params, extracted.failure);
}
