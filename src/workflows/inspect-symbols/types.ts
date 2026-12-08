import type {
  AnalysisErrorCode,
  ExtractRefactorSliceInput,
  FindReferencesInput,
  ListSymbolsInput,
  RefactorSliceReport,
  SymbolListReport,
  SymbolReferencesReport,
} from "../../modules/analysis/public.js";
import type {
  WorkspaceDescriptor,
  WorkspaceErrorCode,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
} from "../../modules/workspace/public.js";
import type { ProjectUnitResolutionErrorCode } from "../shared/projectUnitResolver.js";

export type InspectSymbolsErrorCode =
  | WorkspaceErrorCode
  | AnalysisErrorCode
  | ProjectUnitResolutionErrorCode;

export interface InspectSymbolsError {
  readonly code: InspectSymbolsErrorCode;
  readonly message: string;
}

export interface ListSymbolsWorkflowInput extends ListSymbolsInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
}

export interface ListSymbolsWorkflowReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly symbols: SymbolListReport;
}

export interface FindReferencesWorkflowInput extends FindReferencesInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
}

export interface FindReferencesWorkflowReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly references: SymbolReferencesReport;
}

export interface GetRefactorSliceWorkflowInput extends ExtractRefactorSliceInput {
  readonly targetPath: string;
  readonly projectId?: string;
  readonly tsconfigPath?: string;
}

export interface GetRefactorSliceWorkflowReport {
  readonly schemaVersion: "1.0";
  readonly workspace: WorkspaceDescriptor;
  readonly health: {
    readonly status: WorkspaceHealthStatus;
    readonly checks: readonly WorkspaceHealthCheck[];
  };
  readonly slice: RefactorSliceReport;
}
