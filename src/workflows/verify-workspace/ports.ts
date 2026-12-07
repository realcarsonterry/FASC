import type {
  AnalysisError,
  CapturePublicApiInput,
  OpenAnalysisSessionInput,
  PublicApiSnapshot,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type {
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
  RunVerificationPipelineInput,
  VerificationReport,
} from "../../modules/verification/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";

export interface VerifyWorkspaceDoctorPort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
}

export interface VerifyAnalysisSessionPort {
  collectTypeDiagnostics(): TypeDiagnosticsReport;
  capturePublicApi(input?: CapturePublicApiInput): Result<PublicApiSnapshot, AnalysisError>;
  dispose(): void;
}

export interface VerifyAnalysisSessionFactoryPort {
  openAnalysisSession(
    input: OpenAnalysisSessionInput,
  ): Result<VerifyAnalysisSessionPort, AnalysisError>;
}

export interface VerifyPipelineRunnerPort {
  runVerificationPipeline(input: RunVerificationPipelineInput): Promise<VerificationReport>;
  readonly testCommandResolver?: ProjectTestCommandResolverPort;
  readonly processRunner?: ProcessRunnerPort;
}

export type VerifyWorkspacePorts = VerifyWorkspaceDoctorPort &
  VerifyAnalysisSessionFactoryPort &
  VerifyPipelineRunnerPort;
