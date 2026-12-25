import type {
  ManualRecoveryInfo,
  SandboxTransactionStatus,
} from "../../modules/sandbox/public.js";
import type {
  VerificationDecision,
  VerificationReport,
} from "../../modules/verification/public.js";
import type { WorkspaceRevision } from "../../modules/workspace/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export const EVIDENCE_SCHEMA_VERSION = "1.0" as const;
export const DEFAULT_EVIDENCE_MAX_ENTRIES = 100;
export const DEFAULT_EVIDENCE_LIST_LIMIT = 20;
export const MAX_EVIDENCE_LIST_LIMIT = 100;

export type EvidenceEvictionPolicy = "fifo" | "lru";

export type EvidenceOperationKind =
  | "moveSymbol"
  | "renameSymbol"
  | "extractFunction"
  | "verifiedPatch"
  | "compositeChangeset"
  | "rollback";

export type EvidenceOutcomeStatus =
  | "dry_run_ready"
  | "committed"
  | "committed_with_cleanup_warning"
  | "rolled_back"
  | "blocked"
  | "failed";

export type CleanupDiagnosticStage =
  | "baseline_session_dispose"
  | "candidate_session_dispose"
  | "candidate_service_stop"
  | "sandbox_commit_cleanup"
  | "sandbox_rollback"
  | "evidence_save";

export interface CleanupDiagnostic {
  readonly stage: CleanupDiagnosticStage;
  readonly severity: "warning" | "error";
  readonly message: string;
}

export type ApprovalEvaluationStatus =
  | "approved"
  | "missing_approval"
  | "fingerprint_mismatch"
  | "scope_mismatch"
  | "invalid_metadata";

export interface ApprovalVerificationSummary {
  readonly unknownId: string;
  readonly file: WorkspacePath;
  readonly status: ApprovalEvaluationStatus;
  readonly expectedFingerprint: string | null;
  readonly reason: string;
}

export interface FileDeletionApprovalBinding {
  readonly unknownId: string;
  readonly projectId: string;
  readonly revision: string;
  readonly file: WorkspacePath;
  readonly contentFingerprint: string | null;
  readonly operation: "delete";
  readonly riskReasons: readonly string[];
}

export interface FileDeletionApprovalTemplate {
  readonly unknownId: string;
  readonly sourceFingerprint: string;
  readonly scope: {
    readonly operation: "delete";
    readonly projectId: string;
    readonly revision: string;
    readonly file: WorkspacePath;
    readonly riskReasons: readonly string[];
  };
  readonly approvedBy: string;
  readonly reason: string;
}

export interface FileDeletionApprovalRequestItem {
  readonly binding: FileDeletionApprovalBinding;
  readonly consumers: readonly WorkspacePath[];
  readonly isZeroIncomingReferences: boolean;
  readonly entryRole: string;
  readonly unknownIds: readonly string[];
  readonly riskSummaries: readonly string[];
  readonly humanSummary: string;
  readonly approvalTemplate: FileDeletionApprovalTemplate;
}

export interface HumanApprovalRequest {
  readonly schemaVersion: "1.0";
  readonly autoApproved: false;
  readonly summary: string;
  readonly items: readonly FileDeletionApprovalRequestItem[];
}

export interface EvidenceFailureDetail {
  readonly code: string;
  readonly message: string;
}

export interface EvidenceAppliedFileSummary {
  readonly file: WorkspacePath;
  readonly kind: "created" | "modified" | "deleted";
  readonly beforeFingerprint: string | null;
  readonly afterFingerprint: string | null;
}

export type EvidenceReceiptDetailValue = string | number | boolean | null;

export interface EvidenceReceiptSummary {
  readonly schemaVersion: typeof EVIDENCE_SCHEMA_VERSION;
  readonly operation: EvidenceOperationKind;
  readonly planFingerprint: string;
  readonly appliedFiles: readonly EvidenceAppliedFileSummary[];
  readonly untouchedFilesCount: number;
  readonly syntaxVerified: boolean;
  readonly details: Readonly<Record<string, EvidenceReceiptDetailValue>>;
}

export interface EvidenceTargetSummary {
  readonly symbolId: string | null;
  readonly sourceFile: WorkspacePath | null;
  readonly targetFile: WorkspacePath | null;
  readonly preserveReExport: boolean | null;
  readonly newName?: string | null;
  readonly touchedFiles?: readonly WorkspacePath[];
  readonly summaryLabel?: string;
}

export interface PathSanitizationContext {
  readonly workspaceRoot?: string;
  readonly worktreePath?: string;
  readonly redactedValues?: readonly string[];
}

export interface RefactorEvidenceRecord {
  readonly schemaVersion: typeof EVIDENCE_SCHEMA_VERSION;
  readonly evidenceId: string;
  readonly createdAt: string;
  readonly workspaceId: string | null;
  readonly workspaceName: string | null;
  readonly operation: EvidenceOperationKind;
  readonly dryRun: boolean;
  readonly outcome: EvidenceOutcomeStatus;
  readonly target: EvidenceTargetSummary;
  readonly baseRevision: WorkspaceRevision | null;
  readonly baseSha: string | null;
  readonly mergedCommitSha: string | null;
  readonly planFingerprint: string | null;
  readonly approvalsEvaluated: readonly ApprovalVerificationSummary[];
  readonly approvalRequest?: HumanApprovalRequest;
  readonly transformReceipt: EvidenceReceiptSummary | null;
  readonly gateReport: VerificationReport | null;
  readonly transactionState: SandboxTransactionStatus | null;
  readonly manualRecovery: ManualRecoveryInfo | null;
  readonly error: EvidenceFailureDetail | null;
  readonly cleanupDiagnostics: readonly CleanupDiagnostic[];
  readonly limitations: readonly string[];
}

export interface EvidenceSummaryItem {
  readonly schemaVersion: typeof EVIDENCE_SCHEMA_VERSION;
  readonly evidenceId: string;
  readonly createdAt: string;
  readonly workspaceId: string | null;
  readonly operation: EvidenceOperationKind;
  readonly dryRun: boolean;
  readonly outcome: EvidenceOutcomeStatus;
  readonly symbolId: string | null;
  readonly sourceFile: WorkspacePath | null;
  readonly targetFile: WorkspacePath | null;
  readonly planFingerprint: string | null;
  readonly baseSha: string | null;
  readonly mergedCommitSha: string | null;
  readonly transactionState: SandboxTransactionStatus | null;
  readonly gateDecision: VerificationDecision | null;
  readonly errorCode: string | null;
  readonly cleanupDiagnosticCount: number;
}

export interface ListEvidenceSummaryInput {
  readonly offset?: number;
  readonly limit?: number;
}

export interface EvidenceSummaryPage {
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly items: readonly EvidenceSummaryItem[];
}

export type EvidenceErrorCode =
  | "EVIDENCE_NOT_FOUND"
  | "INVALID_EVIDENCE_ID"
  | "INVALID_PAGINATION"
  | "CORRUPT_EVIDENCE_FILE";

export interface EvidenceError {
  readonly code: EvidenceErrorCode;
  readonly message: string;
}
