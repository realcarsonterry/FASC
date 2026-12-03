import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  DependencyGraphReport,
  OpenAnalysisSessionInput,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export interface PlanWorkspaceDoctorPort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
}

export interface PlanAnalysisSessionPort {
  analyzeDependencyGraph(): DependencyGraphReport;
  scanUnknowns(): UnknownScanReport;
  collectTypeDiagnostics(): TypeDiagnosticsReport;
  captureArchitectureFitness(precomputedGraph?: DependencyGraphReport): ArchitectureFitnessSnapshot;
  discoverRelatedTests(
    precomputedGraph?: DependencyGraphReport,
  ): Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  dispose(): void;
}

export interface PlanAnalysisSessionFactoryPort {
  openAnalysisSession(
    input: OpenAnalysisSessionInput,
  ): Result<PlanAnalysisSessionPort, AnalysisError>;
}

export type PlanRefactorPorts = PlanWorkspaceDoctorPort & PlanAnalysisSessionFactoryPort;
