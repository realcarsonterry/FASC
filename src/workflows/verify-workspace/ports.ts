import type {
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  VerificationProviderPort,
} from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  CapturePublicApiInput,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type {
  CandidateDriftTrackerPort,
  ManagedServiceProfile,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
  RunVerificationPipelineInput,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  CandidateServiceError,
  CandidateServiceLease,
  StartCandidateServicePlan,
} from "../shared/candidateServiceCoordinator.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { LanguageId } from "../../shared/languageId.js";
import type { Result } from "../../shared/result.js";

export interface OpenVerifyAnalysisSessionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface VerifyWorkspaceDoctorPort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
}

export interface VerifyAnalysisSessionPort {
  readonly supportsBuiltinTypeDiagnostics?: boolean;
  collectTypeDiagnostics(): Promise<Result<TypeDiagnosticsReport, AnalysisError>>;
  capturePublicApi(input?: CapturePublicApiInput): Promise<Result<PublicApiSnapshot, AnalysisError>>;
  dispose(): Promise<void>;
}

export interface VerifyAnalysisSessionFactoryPort {
  openAnalysisSession(
    input: OpenVerifyAnalysisSessionInput,
  ): Promise<Result<VerifyAnalysisSessionPort, AnalysisError>>;
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
}

export interface VerifyPipelineRunnerPort {
  runVerificationPipeline(input: RunVerificationPipelineInput): Promise<VerificationReport>;
  getLanguageCapabilities?(languageId: LanguageId): LanguageCapabilityMatrix | null;
  getVerificationProvider?(languageId: LanguageId): VerificationProviderPort | null;
  readonly testCommandResolver?: ProjectTestCommandResolverPort;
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
}

export type VerifyWorkspacePorts = VerifyWorkspaceDoctorPort &
  VerifyAnalysisSessionFactoryPort &
  VerifyPipelineRunnerPort;
