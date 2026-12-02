import type {
  AnalysisError,
  FindReferencesInput,
  ListSymbolsInput,
  OpenAnalysisSessionInput,
  SymbolListReport,
  SymbolReferencesReport,
} from "../../modules/analysis/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";

export interface SymbolInspectionWorkspacePort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
}

export interface SymbolInspectionSessionPort {
  listSymbols(input?: ListSymbolsInput): Result<SymbolListReport, AnalysisError>;
  findReferences(input: FindReferencesInput): Result<SymbolReferencesReport, AnalysisError>;
  dispose(): void;
}

export interface SymbolInspectionSessionFactoryPort {
  openAnalysisSession(
    input: OpenAnalysisSessionInput,
  ): Result<SymbolInspectionSessionPort, AnalysisError>;
}

export type InspectSymbolsPorts = SymbolInspectionWorkspacePort &
  SymbolInspectionSessionFactoryPort;
