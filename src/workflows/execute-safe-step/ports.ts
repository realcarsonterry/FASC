import type {
  AnalysisError,
  CapturePublicApiInput,
  OpenAnalysisSessionInput,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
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
  RunVerificationPipelineInput,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";
import type { EvidenceStorePort } from "../evidence/index.js";

export interface SafeRefactorAnalysisSessionPort {
  scanUnknowns(): UnknownScanReport;
  capturePublicApi(input?: CapturePublicApiInput): Result<PublicApiSnapshot, AnalysisError>;
  collectTypeDiagnostics(): TypeDiagnosticsReport;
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
  readonly sandboxManager: SafeRefactorSandboxPort;
  runVerificationPipeline(input: RunVerificationPipelineInput): Promise<VerificationReport>;
  readonly evidenceStore: EvidenceStorePort;
  readonly processRunner?: ProcessRunnerPort;
  readonly generateEvidenceId?: () => string;
  readonly now?: () => Date;
}
