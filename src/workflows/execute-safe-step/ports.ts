import type {
  ApplyTransformPlanInput,
  ExternalCheckProviderPort,
  LanguageCapabilityMatrix,
  MoveSymbolTransformPlan,
  NativeTransformProviderPort,
  PlanMoveSymbolInput,
  PlanRenameSymbolInput,
  ProjectUnitDescriptor,
  RefactoringError,
  RenameSymbolTransformPlan,
  SyntaxAndPatchSupportPort,
  TransformReceipt,
  VerificationProviderPort,
  WorktreeDependencyProviderPort,
} from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  CapturePublicApiInput,
  DependencyGraphReport,
  ExtractRefactorSliceInput,
  PublicApiSnapshot,
  RefactorSliceReport,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  ApplyVerifiedPatchInput,
  ChangeMeter,
  PatchingError,
  PlanVerifiedPatchInput,
  VerifiedPatchPlan,
  VerifiedPatchReceipt,
} from "../../modules/patching/public.js";
import type {
  BeginTransactionInput,
  CommitOutcome,
  CommitTransactionInput,
  SandboxError,
  SandboxTransactionState,
  WorktreeDependencyContext,
} from "../../modules/sandbox/public.js";
import type {
  CandidateDriftTrackerPort,
  ManagedServiceProfile,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
  RunVerificationPipelineInput,
  StructuralGoalRequest,
  VerificationPolicy,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  ContractDiscoveryReport,
  ContractError,
  DiscoverContractsInput,
} from "../../modules/contracts/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { LanguageId, ProjectUnitId } from "../../shared/languageId.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  EvidenceOperationKind,
  EvidenceReceiptSummary,
  EvidenceStorePort,
  EvidenceTargetSummary,
} from "../evidence/index.js";
import type { AnalysisSnapshotCachePort } from "../shared/analysisSnapshotCachePort.js";
import type {
  CandidateServiceError,
  CandidateServiceLease,
  StartCandidateServicePlan,
} from "../shared/candidateServiceCoordinator.js";

export type {
  CandidateServiceError,
  CandidateServiceLease,
  StartCandidateServicePlan,
} from "../shared/candidateServiceCoordinator.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
  SafeRefactorPlanPayload,
  SafeRefactorReceiptPayload,
  UnknownApprovalScope,
} from "./types.js";

export interface SafeRefactorOpenSessionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface PreparedChangeStepFitnessContext {
  readonly mode?: "refactor" | "lock_behavior";
  readonly patchIntent?: string;
  readonly structuralGoal?: StructuralGoalRequest;
}

export interface PreparedChangeStep {
  readonly operationKind: EvidenceOperationKind;
  readonly projectId?: ProjectUnitId;
  readonly tsconfigPath?: WorkspacePath;
  readonly projectConfigPath?: WorkspacePath;
  readonly planFingerprint: string;
  readonly affectedFiles: readonly WorkspacePath[];
  readonly deletedFiles?: readonly WorkspacePath[];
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
  recheckBudget?(): Result<void, SafeRefactorFailureDetail>;
  readonly rawReceipt: SafeRefactorReceiptPayload;
  readonly evidenceReceipt: EvidenceReceiptSummary;
}

export interface ApplyInWorktreeOptions {
  readonly blockingFiles?: ReadonlySet<WorkspacePath>;
  readonly readonlyDependencyLookupRoots?: readonly string[];
  readonly approvedDeleteFingerprints?: Readonly<Record<WorkspacePath, string>>;
  readonly requiredDeleteApprovalPaths?: readonly WorkspacePath[];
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
    projectUnit: ProjectUnitDescriptor,
  ): Promise<Result<PreparedChangeExecution, SafeRefactorFailureDetail>>;
  buildFallbackTarget(input: ExecuteSafeRefactorStepInput): EvidenceTargetSummary;
}

export interface SafeRefactorAnalysisSessionPort {
  readonly supportsBuiltinTypeDiagnostics?: boolean;
  analyzeDependencyGraph?(): Promise<Result<DependencyGraphReport, AnalysisError>>;
  scanUnknowns(): Promise<Result<UnknownScanReport, AnalysisError>>;
  capturePublicApi(input?: CapturePublicApiInput): Promise<Result<PublicApiSnapshot, AnalysisError>>;
  collectTypeDiagnostics(): Promise<Result<TypeDiagnosticsReport, AnalysisError>>;
  captureArchitectureFitness(): Promise<Result<ArchitectureFitnessSnapshot, AnalysisError>>;
  extractRefactorSlice?(
    input: ExtractRefactorSliceInput,
  ): Promise<Result<RefactorSliceReport, AnalysisError>>;
  dispose(): Promise<void>;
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
  discoverContracts?(
    input: DiscoverContractsInput,
  ): Promise<Result<ContractDiscoveryReport, ContractError>>;
  openAnalysisSession(
    input: SafeRefactorOpenSessionInput,
  ): Promise<Result<SafeRefactorAnalysisSessionPort, AnalysisError>>;
  getLanguageCapabilities?(languageId: LanguageId): LanguageCapabilityMatrix | null;
  getNativeTransformProvider?(languageId: LanguageId): NativeTransformProviderPort | null;
  getSyntaxSupport?(languageId: LanguageId): SyntaxAndPatchSupportPort | null;
  getVerificationProvider?(languageId: LanguageId): VerificationProviderPort | null;
  getWorktreeDependencyProvider?(languageId: LanguageId): WorktreeDependencyProviderPort | null;
  getExternalCheckProviders?(languageId: LanguageId): readonly ExternalCheckProviderPort[];
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
  planMoveSymbol?(
    input: PlanMoveSymbolInput,
  ):
    | Promise<Result<MoveSymbolTransformPlan, RefactoringError>>
    | Result<MoveSymbolTransformPlan, RefactoringError>;
  planRenameSymbol?(
    input: PlanRenameSymbolInput,
  ):
    | Promise<Result<RenameSymbolTransformPlan, RefactoringError>>
    | Result<RenameSymbolTransformPlan, RefactoringError>;
  applyTransformPlan?(
    input: ApplyTransformPlanInput,
  ):
    | Promise<Result<TransformReceipt, RefactoringError>>
    | Result<TransformReceipt, RefactoringError>;
  createChangeMeter?(root: string, maxFiles: number, maxLines: number): ChangeMeter;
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
  readonly analysisSnapshotCache?: AnalysisSnapshotCachePort;
  readonly processRunner?: ProcessRunnerPort;
  startCandidateService?(
    plan: StartCandidateServicePlan,
    signal?: AbortSignal,
  ): Promise<Result<CandidateServiceLease, CandidateServiceError>>;
  loadManagedServiceProfile?(
    worktreePath: string,
    profileId: string,
  ): Promise<Result<ManagedServiceProfile, CandidateServiceError>>;
  computeCandidateFingerprint?(
    worktreePath: string,
    excludeRelativeDirs?: readonly string[],
  ): Promise<Result<string, { readonly code: string; readonly message: string }>>;
  createCandidateDriftTracker?(
    worktreePath: string,
    excludeRelativeDirs?: readonly string[],
  ): CandidateDriftTrackerPort;
  readPassEnvValuesForRedaction?(keys: readonly string[]): readonly string[];
  readFileFingerprint?(input: {
    readonly workspaceRootPath: string;
    readonly filePath: WorkspacePath;
  }): Result<string | null, { readonly code: string; readonly message: string }>;
  readonly generateEvidenceId?: () => string;
  readonly now?: () => Date;
}
