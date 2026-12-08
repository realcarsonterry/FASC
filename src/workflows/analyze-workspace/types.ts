import type {
  AnalysisErrorCode,
  DependencyGraphReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  WorkspaceDescriptor,
  WorkspaceErrorCode,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
} from "../../modules/workspace/public.js";
import type { ProjectUnitResolutionErrorCode } from "../shared/projectUnitResolver.js";

export type WorkflowErrorCode =
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | ProjectUnitResolutionErrorCode;

export interface WorkflowError {
  readonly code: WorkflowErrorCode;
  readonly message: string;
}

export interface DoctorWorkspaceInput {
  readonly targetPath: string;
  readonly tsconfigPath?: string;
}

export interface AnalyzeWorkspaceInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
}

export interface AnalyzeWorkspaceReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly dependencyGraph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly limitations: readonly string[];
}
