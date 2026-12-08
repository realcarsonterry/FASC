import type {
  AnalysisErrorCode,
  ArchitectureAssessmentReport,
  EvolutionEvidenceReport,
  ModuleDependencyMap,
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

export type AssessWorkflowErrorCode =
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | ContractErrorCode
  | SarifErrorCode
  | ProjectUnitResolutionErrorCode;

export interface AssessWorkflowError {
  readonly code: AssessWorkflowErrorCode;
  readonly message: string;
}

export interface AssessArchitectureInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
  readonly sinceDays?: number;
  readonly moduleDepth?: number;
  readonly sarifPaths?: readonly string[];
  readonly includeDeadCode?: boolean;
}

export type ProjectUnitAssessmentEntry =
  | {
      readonly status: "ok";
      readonly projectId: ProjectUnitId;
      readonly language: LanguageId;
      readonly rootPath: ProjectRootPath;
      readonly fileCount: number;
      readonly edgeCount: number;
      readonly cycleCount: number;
      readonly unknownCount: number;
      readonly escapeHatchCount: number;
    }
  | {
      readonly status: "error";
      readonly projectId: ProjectUnitId;
      readonly language: LanguageId;
      readonly rootPath: ProjectRootPath;
      readonly error: AssessWorkflowError;
    };

export interface AssessArchitectureReport {
  readonly schemaVersion: "1.0";
  readonly projectScope: "single" | "workspace";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly evolution: EvolutionEvidenceReport;
  readonly moduleDependencies: ModuleDependencyMap;
  readonly assessment: ArchitectureAssessmentReport;
  readonly byProject: readonly ProjectUnitAssessmentEntry[];
  readonly contractSummary?: ContractDiscoveryReport;
  readonly limitations: readonly string[];
}
