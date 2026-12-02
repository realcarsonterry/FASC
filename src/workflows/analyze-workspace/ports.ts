import type {
  AnalysisError,
  DependencyGraphReport,
  OpenAnalysisSessionInput,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";

export interface WorkspaceDoctorPort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
}

export interface AnalysisSessionPort {
  analyzeDependencyGraph(): DependencyGraphReport;
  scanUnknowns(): UnknownScanReport;
  dispose(): void;
}

export interface AnalysisSessionFactoryPort {
  openAnalysisSession(
    input: OpenAnalysisSessionInput,
  ): Result<AnalysisSessionPort, AnalysisError>;
}

export type AnalyzeWorkspacePorts = WorkspaceDoctorPort & AnalysisSessionFactoryPort;
