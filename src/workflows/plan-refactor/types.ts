import type {
  AnalysisErrorCode,
  DependencyGraphSummary,
  RefactorPlanReport,
  TypeDiagnosticsReport,
  UnknownScanSummary,
} from "../../modules/analysis/public.js";
import type {
  WorkspaceDescriptor,
  WorkspaceErrorCode,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
} from "../../modules/workspace/public.js";
import type { ProjectUnitResolutionErrorCode } from "../shared/projectUnitResolver.js";

export type PlanWorkflowErrorCode =
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | ProjectUnitResolutionErrorCode;

export interface PlanWorkflowError {
  readonly code: PlanWorkflowErrorCode;
  readonly message: string;
}

export interface PlanRefactorInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
}

export interface PlanRefactorReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly dependencyGraphSummary: DependencyGraphSummary;
  readonly unknownsSummary: UnknownScanSummary;
  readonly diagnostics: TypeDiagnosticsReport;
  readonly plan: RefactorPlanReport;
  readonly limitations: readonly string[];
}
