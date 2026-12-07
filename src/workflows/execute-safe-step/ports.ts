import type { SyntaxAndPatchSupportPort } from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  CapturePublicApiInput,
  OpenAnalysisSessionInput,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  ApplyVerifiedPatchInput,
  PatchingError,
  PlanVerifiedPatchInput,
  VerifiedPatchPlan,
  VerifiedPatchReceipt,
} from "../../modules/patching/public.js";
import type {
  ApplyTransformPlanInput,
  MoveSymbolTransformPlan,
  PlanMoveSymbolInput,
  PlanRenameSymbolInput,
  RefactoringError,
  RenameSymbolTransformPlan,
  TransformReceipt,
} from "../../modules/refactoring/public.js";
import type {
  BeginTransactionInput,
  CommitOutcome,
  CommitTransactionInput,
  SandboxError,
  SandboxTransactionState,
  WorktreeDependencyContext,
} from "../../modules/sandbox/public.js";
import type {
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
  RunVerificationPipelineInput,
  VerificationPolicy,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  EvidenceOperationKind,
  EvidenceReceiptSummary,
  EvidenceStorePort,
  EvidenceTargetSummary,
} from "../evidence/index.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
  SafeRefactorPlanPayload,
  SafeRefactorReceiptPayload,
  UnknownApprovalScope,
} from "./types.js";

export interface PreparedChangeStepFitnessContext {
  readonly mode?: "refactor" | "lock_behavior";
  readonly patchIntent?: string;
}

export interface PreparedChangeStep {
  readonly operationKind: EvidenceOperationKind;
  readonly tsconfigPath: WorkspacePath;
  readonly planFingerprint: string;
  readonly affectedFiles: readonly WorkspacePath[];
  readonly expectedFileFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  readonly defaultCommitMessage: string;
  readonly evidenceTarget: EvidenceTargetSummary;
  matchesApprovalScope(scope: UnknownApprovalScope): boolean;
  describeScope(): string;
  readonly rawPlan: SafeRefactorPlanPayload;
  readonly verificationPolicyOverride?: VerificationPolicy;
  readonly fitnessContext?: PreparedChangeStepFitnessContext;
  readonly extraLimitations?: readonly string[];
  readonly requireTestScript?: boolean;
}

export interface AppliedChangeResult {
  readonly rawReceipt: SafeRefactorReceiptPayload;
  readonly evidenceReceipt: EvidenceReceiptSummary;
}

export interface ApplyInWorktreeOptions {
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface PreparedChangeExecution {
  readonly step: PreparedChangeStep;
  applyInWorktree(
    worktreeRoot: string,
    options?: ApplyInWorktreeOptions,
  ):
    | Promise<Result<AppliedChangeResult, SafeRefactorFailureDetail>>
    | Result<AppliedChangeResult, SafeRefactorFailureDetail>;
}

export interface RefactoringChangeAdapter {
  prepare(
    input: ExecuteSafeRefactorStepInput,
    tsconfigPath: WorkspacePath,
  ): Result<PreparedChangeExecution, SafeRefactorFailureDetail>;
  buildFallbackTarget(input: ExecuteSafeRefactorStepInput): EvidenceTargetSummary;
}

export interface SafeRefactorAnalysisSessionPort {
  scanUnknowns(): UnknownScanReport;
  capturePublicApi(input?: CapturePublicApiInput): Result<PublicApiSnapshot, AnalysisError>;
  collectTypeDiagnostics(): TypeDiagnosticsReport;
  captureArchitectureFitness(): ArchitectureFitnessSnapshot;
  dispose(): void;
}

export interface SafeRefactorTransactionPort {
  readonly id: string;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly tempBranch: string;
  readonly worktreePath: string;
  readonly dependencyContext: WorktreeDependencyContext;
  getState(): SandboxTransactionState;
  markExecuting(): SandboxTransactionState;
  markVerified(): SandboxTransactionState;
  commit(input: CommitTransactionInput): Promise<Result<CommitOutcome, SandboxError>>;
  rollback(): Promise<Result<SandboxTransactionState, SandboxError>>;
}

export interface SafeRefactorSandboxPort {
  begin(
    input: BeginTransactionInput,
  ): Promise<Result<SafeRefactorTransactionPort, SandboxError>>;
}

export interface ExecuteSafeRefactorPorts {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
  openAnalysisSession(
    input: OpenAnalysisSessionInput,
  ): Result<SafeRefactorAnalysisSessionPort, AnalysisError>;
  planMoveSymbol(input: PlanMoveSymbolInput): Result<MoveSymbolTransformPlan, RefactoringError>;
  planRenameSymbol(
    input: PlanRenameSymbolInput,
  ): Result<RenameSymbolTransformPlan, RefactoringError>;
  applyTransformPlan(input: ApplyTransformPlanInput): Result<TransformReceipt, RefactoringError>;
  planVerifiedPatch?(input: PlanVerifiedPatchInput): Result<VerifiedPatchPlan, PatchingError>;
  applyVerifiedPatch?(
    input: ApplyVerifiedPatchInput,
  ): Promise<Result<VerifiedPatchReceipt, PatchingError>>;
  readonly syntaxSupport?: SyntaxAndPatchSupportPort;
  readonly testCommandResolver?: ProjectTestCommandResolverPort;
  readonly lockBehaviorTestRequirement?: string;
  readonly sandboxManager: SafeRefactorSandboxPort;
  runVerificationPipeline(input: RunVerificationPipelineInput): Promise<VerificationReport>;
  readonly evidenceStore: EvidenceStorePort;
  readonly processRunner?: ProcessRunnerPort;
  readonly generateEvidenceId?: () => string;
  readonly now?: () => Date;
}
