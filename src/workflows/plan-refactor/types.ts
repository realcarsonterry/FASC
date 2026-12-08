import type {
  AnalysisErrorCode,
  DependencyGraphSummary,
  RefactorPlanReport,
  TypeDiagnosticsReport,
  UnknownScanSummary,
} from "../../modules/analysis/public.js";
import type {
  ContractDiscoveryReport,
  ContractErrorCode,
} from "../../modules/contracts/public.js";
import type { SarifErrorCode } from "../../modules/sarif/public.js";
import type {
  WorkspaceDescriptor,
  WorkspaceErrorCode,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
} from "../../modules/workspace/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../shared/languageId.js";
import type { ProjectUnitResolutionErrorCode } from "../shared/projectUnitResolver.js";

export type PlanWorkflowErrorCode =
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | ContractErrorCode
  | SarifErrorCode
  | ProjectUnitResolutionErrorCode;

export interface PlanWorkflowError {
  readonly code: PlanWorkflowErrorCode;
  readonly message: string;
}

export interface PlanRefactorInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
  readonly sarifPaths?: readonly string[];
}

export interface WorkspacePlanSummary {
  readonly totalProjects: number;
  readonly succeededProjects: number;
  readonly failedProjects: number;
  readonly totalFiles: number;
  readonly totalWorkOrders: number;
  readonly contractAssetCount: number;
  readonly contractImpactLinkCount: number;
}

export type ProjectUnitPlanEntry =
  | {
      readonly status: "ok";
      readonly projectId: ProjectUnitId;
      readonly language: LanguageId;
      readonly rootPath: ProjectRootPath;
      readonly dependencyGraphSummary: DependencyGraphSummary;
      readonly unknownsSummary: UnknownScanSummary;
      readonly diagnostics: TypeDiagnosticsReport;
      readonly plan: RefactorPlanReport;
      readonly limitations: readonly string[];
    }
  | {
      readonly status: "error";
      readonly projectId: ProjectUnitId;
      readonly language: LanguageId;
      readonly rootPath: ProjectRootPath;
      readonly error: PlanWorkflowError;
    };

export interface PlanRefactorReport {
  readonly schemaVersion: "1.0";
  readonly projectScope?: "single" | "workspace";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly dependencyGraphSummary: DependencyGraphSummary;
  readonly unknownsSummary: UnknownScanSummary;
  readonly diagnostics: TypeDiagnosticsReport;
  readonly plan: RefactorPlanReport;
  readonly workspaceSummary?: WorkspacePlanSummary;
  readonly byProject?: readonly ProjectUnitPlanEntry[];
  readonly contractSummary?: ContractDiscoveryReport;
  readonly limitations: readonly string[];
}
