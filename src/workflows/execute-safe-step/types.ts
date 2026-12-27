import type {
  ApiScopeRequest,
  MoveClosureOptions,
  PublicExportRenamePolicy,
  RefactoringErrorCode,
  TransformPlan,
  TransformReceipt,
} from "../../languages/contracts/public.js";
import type { AnalysisErrorCode } from "../../modules/analysis/public.js";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
  PatchingErrorCode,
  VerifiedPatchPlan,
  VerifiedPatchReceipt,
} from "../../modules/patching/public.js";
import type {
  ManualRecoveryInfo,
  SandboxErrorCode,
  SandboxTransactionStatus,
  WorktreeDependencyStrategy,
} from "../../modules/sandbox/public.js";
import type {
  ApplicationAlternativeVerificationKind,
  ExecutionAuthorization as VerificationExecutionAuthorization,
  ManagedServiceProfile,
  StructuralGoalRequest,
  TestTarget,
  VerificationPolicy,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  CompositeChangesetPlan,
  CompositeChangesetReceipt,
  CompositeChangesetRequest,
} from "./compositeChangeTypes.js";
import type {
  WorkspaceDescriptor,
  WorkspaceErrorCode,
} from "../../modules/workspace/public.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ApprovalVerificationSummary,
  CleanupDiagnostic,
  HumanApprovalRequest,
} from "../evidence/index.js";
import type { ProjectUnitResolutionErrorCode } from "../shared/projectUnitResolver.js";

export type SafeRefactorTransformRequest =
  | {
      readonly kind: "moveSymbol";
      readonly symbolId: string;
      readonly targetFile: string;
      readonly preserveReExport?: boolean;
      readonly closure?: MoveClosureOptions;
      readonly allowPlainClass?: boolean;
    }
  | {
      readonly kind: "renameSymbol";
      readonly symbolId: string;
      readonly newName: string;
      readonly publicExportPolicy?: PublicExportRenamePolicy;
    }
  | {
      readonly kind: "extractFunction";
      readonly symbolId: string;
      readonly methodName?: string;
      readonly newFunctionName: string;
      readonly startLine: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "verifiedPatch";
      readonly mode: PatchExecutionMode;
      readonly intent: PatchIntent;
      readonly operations: readonly PatchFileOperationInput[];
      readonly policy?: Partial<PatchBlastRadiusPolicy>;
    }
  | CompositeChangesetRequest;

export type UnknownApprovalScope =
  | {
      readonly operation: "compositeChangeset";
      readonly projectId: string;
      readonly revision: string;
      readonly planFingerprint: string;
    }
  | {
      readonly operation: "moveSymbol";
      readonly symbolId: string;
      readonly sourceFile: WorkspacePath;
      readonly targetFile: WorkspacePath;
    }
  | {
      readonly operation: "renameSymbol";
      readonly symbolId: string;
      readonly sourceFile: WorkspacePath;
      readonly newName: string;
    }
  | {
      readonly operation: "extractFunction";
      readonly symbolId: string;
      readonly sourceFile: WorkspacePath;
      readonly newFunctionName: string;
    }
  | {
      readonly operation: "verifiedPatch";
      readonly planFingerprint?: string;
      readonly touchedFiles?: readonly WorkspacePath[];
    }
  | {
      readonly operation: "delete";
      readonly projectId: string;
      readonly revision: string;
      readonly file: WorkspacePath;
      readonly riskReasons: readonly string[];
    };

export interface UnknownApprovalRecord {
  readonly unknownId: string;
  readonly sourceFingerprint: string;
  readonly scope: UnknownApprovalScope;
  readonly approvedBy: string;
  readonly reason: string;
  readonly approvedAt?: string;
}

export interface ExecuteSafeRefactorStepInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
  readonly requireFullToolchain?: boolean;
  readonly transform: SafeRefactorTransformRequest;
  readonly dryRun?: boolean;
  readonly expectedRevision?: string;
  readonly approvals?: readonly UnknownApprovalRecord[];
  readonly dependencyStrategy?: WorktreeDependencyStrategy;
  readonly dependencyInstallTimeoutMs?: number;
  readonly verificationPolicy?: VerificationPolicy;
  readonly structuralGoal?: StructuralGoalRequest;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  /** Protection-scope request; mutually exclusive with `publicApiEntryFiles`. */
  readonly publicApiScope?: ApiScopeRequest;
  readonly executionAuthorization?: VerificationExecutionAuthorization;
  readonly typecheckEngine?: "builtin" | "local";
  readonly passEnv?: readonly string[];
  readonly testTarget?: TestTarget;
  readonly serviceProfile?: ManagedServiceProfile;
  readonly alternativeVerification?: ApplicationAlternativeVerificationKind;
  readonly commitMessage?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly signal?: AbortSignal;
}

export type WorkflowSpecificRefactorErrorCode =
  | ProjectUnitResolutionErrorCode
  | "CAPABILITY_UNSUPPORTED"
  | "CHANGESET_CONFLICT"
  | "CHANGESET_DIFF_UNAVAILABLE"
  | "CHANGESET_ACTUAL_BUDGET_EXCEEDED"
  | "CHANGESET_SCOPE_EXPANDED"
  | "STRUCTURAL_GOAL_UNMET"
  | "REQUEST_CANCELLED"
  | "CROSS_PROJECT_PATCH_BLOCKED"
  | "CONTRACT_IMPACT_WARNING"
  | "GIT_REQUIRED_FOR_TRANSACTION"
  | "SUBDIRECTORY_WORKSPACE_UNSUPPORTED"
  | "SUBMODULE_BOUNDARY_UNSUPPORTED"
  | "WORKTREE_DEPENDENCY_INSTALL_FAILED"
  | "LOCK_BEHAVIOR_REQUIRES_TEST_SCRIPT"
  | "REVISION_MISMATCH"
  | "HUMAN_APPROVAL_REQUIRED"
  | "BLOCKING_UNKNOWN_REQUIRES_APPROVAL"
  | "APPROVAL_FINGERPRINT_MISMATCH"
  | "APPROVAL_SCOPE_MISMATCH"
  | "APPROVAL_METADATA_INVALID"
  | "VERIFICATION_BLOCKED"
  | "VERIFICATION_REQUIRES_APPROVAL"
  | "VERIFICATION_INCONCLUSIVE"
  | "TEST_TARGET_UNVERIFIED"
  | "CANDIDATE_DRIFT"
  | "EXECUTION_AUTHORIZATION_REQUIRED"
  | "MERGE_CONFLICT"
  | "SANDBOX_ROLLBACK_FAILED"
  | "UNEXPECTED_EXECUTION_ERROR";

export type SafeRefactorErrorCode =
  | WorkflowSpecificRefactorErrorCode
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | RefactoringErrorCode
  | PatchingErrorCode
  | SandboxErrorCode;

export type SafeRefactorPlanPayload = TransformPlan | VerifiedPatchPlan | CompositeChangesetPlan;
export type SafeRefactorReceiptPayload =
  | TransformReceipt
  | VerifiedPatchReceipt
  | CompositeChangesetReceipt;

export interface SafeRefactorFailureDetail {
  readonly code: SafeRefactorErrorCode;
  readonly message: string;
}

interface SafeRefactorOutcomeBase {
  readonly schemaVersion: "1.0";
  readonly evidenceId: string;
  readonly workspace: WorkspaceDescriptor | null;
  readonly approvals: readonly ApprovalVerificationSummary[];
  readonly cleanupDiagnostics: readonly CleanupDiagnostic[];
  readonly limitations: readonly string[];
}

export interface SafeRefactorDryRunOutcome extends SafeRefactorOutcomeBase {
  readonly status: "dry_run_ready";
  readonly workspace: WorkspaceDescriptor;
  readonly plan: SafeRefactorPlanPayload;
}

export interface SafeRefactorCommittedOutcome extends SafeRefactorOutcomeBase {
  readonly status: "committed";
  readonly workspace: WorkspaceDescriptor;
  readonly baseSha: string;
  readonly mergedCommitSha: string;
  readonly plan: SafeRefactorPlanPayload;
  readonly receipt: SafeRefactorReceiptPayload;
  readonly gateReport: VerificationReport;
  readonly transactionState: "committed";
}

export interface SafeRefactorCommittedWithWarningOutcome extends SafeRefactorOutcomeBase {
  readonly status: "committed_with_cleanup_warning";
  readonly workspace: WorkspaceDescriptor;
  readonly baseSha: string;
  readonly mergedCommitSha: string;
  readonly plan: SafeRefactorPlanPayload;
  readonly receipt: SafeRefactorReceiptPayload;
  readonly gateReport: VerificationReport;
  readonly transactionState: "committed_with_cleanup_pending";
  readonly manualRecovery: ManualRecoveryInfo;
}

export interface SafeRefactorRolledBackOutcome extends SafeRefactorOutcomeBase {
  readonly status: "rolled_back";
  readonly workspace: WorkspaceDescriptor;
  readonly baseSha: string;
  readonly plan: SafeRefactorPlanPayload;
  readonly receipt: SafeRefactorReceiptPayload | null;
  readonly gateReport: VerificationReport | null;
  readonly transactionState: SandboxTransactionStatus;
  readonly reason: SafeRefactorFailureDetail;
}

export interface SafeRefactorBlockedOutcome extends SafeRefactorOutcomeBase {
  readonly status: "blocked";
  readonly plan: SafeRefactorPlanPayload | null;
  readonly reason: SafeRefactorFailureDetail;
  readonly approvalRequest?: HumanApprovalRequest;
}

export interface SafeRefactorFailedOutcome extends SafeRefactorOutcomeBase {
  readonly status: "failed";
  readonly baseSha: string | null;
  readonly plan: SafeRefactorPlanPayload | null;
  readonly receipt: SafeRefactorReceiptPayload | null;
  readonly gateReport: VerificationReport | null;
  readonly transactionState: SandboxTransactionStatus | null;
  readonly manualRecovery: ManualRecoveryInfo | null;
  readonly reason: SafeRefactorFailureDetail;
}

export type SafeRefactorOutcome =
  | SafeRefactorDryRunOutcome
  | SafeRefactorCommittedOutcome
  | SafeRefactorCommittedWithWarningOutcome
  | SafeRefactorRolledBackOutcome
  | SafeRefactorBlockedOutcome
  | SafeRefactorFailedOutcome;
