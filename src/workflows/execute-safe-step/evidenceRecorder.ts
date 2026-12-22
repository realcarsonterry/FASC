import type { ManualRecoveryInfo, SandboxTransactionStatus } from "../../modules/sandbox/public.js";
import type { VerificationReport } from "../../modules/verification/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import {
  EVIDENCE_SCHEMA_VERSION,
  sanitizeEvidenceRecord,
  sanitizeTextForEvidence,
} from "../evidence/index.js";
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
  EvidenceOperationKind,
  EvidenceReceiptSummary,
  EvidenceTargetSummary,
  HumanApprovalRequest,
  PathSanitizationContext,
  RefactorEvidenceRecord,
} from "../evidence/index.js";
import type { PreparedChangeStep } from "./changeAdapter.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type { ExecuteSafeRefactorStepInput, SafeRefactorFailureDetail } from "./types.js";

export interface ExecutionContextMeta {
  readonly evidenceId: string;
  readonly createdAt: string;
  readonly input: ExecuteSafeRefactorStepInput;
  readonly fallbackOperation: EvidenceOperationKind;
  readonly fallbackTarget: EvidenceTargetSummary;
  readonly cleanupDiagnostics: CleanupDiagnostic[];
}

export interface EvidenceDraft {
  readonly meta: ExecutionContextMeta;
  readonly workspace: WorkspaceDescriptor | null;
  readonly baseSha: string | null;
  readonly mergedCommitSha: string | null;
  readonly step: PreparedChangeStep | null;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly approvalRequest?: HumanApprovalRequest;
  readonly evidenceReceipt: EvidenceReceiptSummary | null;
  readonly gateReport: VerificationReport | null;
  readonly transactionState: SandboxTransactionStatus | null;
  readonly manualRecovery: ManualRecoveryInfo | null;
  readonly outcome: RefactorEvidenceRecord["outcome"];
  readonly error: SafeRefactorFailureDetail | null;
  readonly limitations: readonly string[];
  readonly sanitizationContext: PathSanitizationContext;
}

export async function saveEvidenceSafely(
  ports: ExecuteSafeRefactorPorts,
  draft: EvidenceDraft,
): Promise<RefactorEvidenceRecord> {
  const { workspace, step } = draft;
  const rawRecord: RefactorEvidenceRecord = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: draft.meta.evidenceId,
    createdAt: draft.meta.createdAt,
    workspaceId: workspace !== null ? workspace.workspaceId : null,
    workspaceName: workspace !== null ? workspace.name : null,
    operation: step !== null ? step.operationKind : draft.meta.fallbackOperation,
    dryRun: draft.meta.input.dryRun === true,
    outcome: draft.outcome,
    target: step !== null ? step.evidenceTarget : draft.meta.fallbackTarget,
    baseRevision: workspace !== null ? workspace.revision : null,
    baseSha: draft.baseSha,
    mergedCommitSha: draft.mergedCommitSha,
    planFingerprint: step !== null ? step.planFingerprint : null,
    approvalsEvaluated: draft.approvals,
    ...(draft.approvalRequest !== undefined ? { approvalRequest: draft.approvalRequest } : {}),
    transformReceipt: draft.evidenceReceipt,
    gateReport: draft.gateReport,
    transactionState: draft.transactionState,
    manualRecovery: draft.manualRecovery,
    error: draft.error,
    cleanupDiagnostics: draft.meta.cleanupDiagnostics,
    limitations: [...new Set(draft.limitations)],
  };

  const sanitized = sanitizeEvidenceRecord(rawRecord, draft.sanitizationContext);
  try {
    await ports.evidenceStore.save(sanitized);
    return sanitized;
  } catch (saveError: unknown) {
    const detail = saveError instanceof Error ? saveError.message : "Unknown evidence store error.";
    const saveDiag: CleanupDiagnostic = {
      stage: "evidence_save",
      severity: "error",
      message: sanitizeTextForEvidence(
        `Failed to persist evidence: ${detail}`,
        draft.sanitizationContext,
      ),
    };
    draft.meta.cleanupDiagnostics.push(saveDiag);
    return { ...sanitized, cleanupDiagnostics: [...sanitized.cleanupDiagnostics, saveDiag] };
  }
}
