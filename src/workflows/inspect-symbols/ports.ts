import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  ExtractRefactorSliceInput,
  FindReferencesInput,
  ListSymbolsInput,
  RefactorSliceReport,
  SymbolListReport,
  SymbolReferencesReport,
} from "../../modules/analysis/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";

export interface OpenInspectSymbolsSessionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface SymbolInspectionWorkspacePort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
}

export interface SymbolInspectionSessionPort {
  listSymbols(input?: ListSymbolsInput): Promise<Result<SymbolListReport, AnalysisError>>;
  findReferences(input: FindReferencesInput): Promise<Result<SymbolReferencesReport, AnalysisError>>;
  extractRefactorSlice(
    input: ExtractRefactorSliceInput,
  ): Promise<Result<RefactorSliceReport, AnalysisError>>;
  dispose(): Promise<void>;
}

export interface SymbolInspectionSessionFactoryPort {
  openAnalysisSession(
    input: OpenInspectSymbolsSessionInput,
  ): Promise<Result<SymbolInspectionSessionPort, AnalysisError>>;
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
}

export type InspectSymbolsPorts = SymbolInspectionWorkspacePort &
  SymbolInspectionSessionFactoryPort;
