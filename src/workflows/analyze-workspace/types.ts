import type {
  ApiScopeRequest,
  GraphView,
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import type {
  AnalysisErrorCode,
  DependencyGraphReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  ContractDiscoveryReport,
  ContractErrorCode,
} from "../../modules/contracts/public.js";
import type { WorktreeDependencyStrategy } from "../../modules/sandbox/public.js";
import type {
  ExecutionAuthorization,
  VerificationPolicy,
} from "../../modules/verification/public.js";
import type {
  WorkspaceDescriptor,
  WorkspaceDoctorReport,
  WorkspaceErrorCode,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
  WorkspaceStackInventory,
} from "../../modules/workspace/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../shared/languageId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ProjectUnitResolutionErrorCode } from "../shared/projectUnitResolver.js";
import type { TypecheckEnginePreference } from "../shared/typecheckSourceSelector.js";
import type { VerificationPreflightPlanReport } from "../shared/verificationPreflightPlan.js";

export type WorkflowErrorCode =
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | ContractErrorCode
  | ProjectUnitResolutionErrorCode;

export interface WorkflowError {
  readonly code: WorkflowErrorCode;
  readonly message: string;
}

export interface DoctorWorkspaceInput {
  readonly targetPath: string;
  readonly tsconfigPath?: string;
  readonly includeStackInventory?: boolean;
  readonly explainGates?: boolean;
  readonly projectId?: string;
  readonly policy?: VerificationPolicy;
  readonly dependencyStrategy?: WorktreeDependencyStrategy;
  readonly publicApiScope?: ApiScopeRequest;
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly typecheckEngine?: TypecheckEnginePreference;
  readonly executionAuthorization?: ExecutionAuthorization;
}

export type DoctorWorkspaceReport = WorkspaceDoctorReport & {
  readonly gatePlan?: VerificationPreflightPlanReport;
};

export interface DiscoverWorkspaceInput {
  readonly targetPath: string;
  readonly tsconfigPath?: string;
}

export interface DiscoverWorkspaceReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly projects: readonly ProjectUnitDescriptor[];
  readonly stackInventory: WorkspaceStackInventory;
  readonly capabilities: readonly LanguageCapabilityMatrix[];
  readonly contracts: ContractDiscoveryReport;
  readonly unmanagedPaths: readonly WorkspacePath[];
  readonly limitations: readonly string[];
}

export interface AnalyzeWorkspaceInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
  readonly view?: GraphView;
  readonly unknownsLimit?: number;
  readonly onlyBlocking?: boolean;
}

export interface WorkspaceAnalysisSummary {
  readonly totalProjects: number;
  readonly succeededProjects: number;
  readonly failedProjects: number;
  readonly totalFiles: number;
  readonly totalEdges: number;
  readonly totalCycles: number;
  readonly totalUnknowns: number;
  readonly contractAssetCount: number;
  readonly contractImpactLinkCount: number;
}

export type ProjectUnitAnalysisEntry =
  | {
      readonly status: "ok";
      readonly projectId: ProjectUnitId;
      readonly language: LanguageId;
      readonly rootPath: ProjectRootPath;
      readonly dependencyGraph: DependencyGraphReport;
      readonly unknowns: UnknownScanReport;
      readonly limitations: readonly string[];
    }
  | {
      readonly status: "error";
      readonly projectId: ProjectUnitId;
      readonly language: LanguageId;
      readonly rootPath: ProjectRootPath;
      readonly error: WorkflowError;
    };

export interface AnalyzeWorkspaceReport {
  readonly schemaVersion: "1.0";
  readonly projectScope?: "single" | "workspace";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly dependencyGraph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly workspaceSummary?: WorkspaceAnalysisSummary;
  readonly byProject?: readonly ProjectUnitAnalysisEntry[];
  readonly contractSummary?: ContractDiscoveryReport;
  readonly limitations: readonly string[];
}
