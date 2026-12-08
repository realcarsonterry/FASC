import type {
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  DependencyGraphReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  ContractDiscoveryReport,
  ContractError,
  DiscoverContractsInput,
} from "../../modules/contracts/public.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
} from "../../modules/workspace/public.js";
import type { Result } from "../../shared/result.js";

export interface OpenWorkspaceAnalysisSessionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface WorkspaceDoctorPort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
  listCapabilityMatrices?(): readonly LanguageCapabilityMatrix[];
  discoverContracts?(
    input: DiscoverContractsInput,
  ): Promise<Result<ContractDiscoveryReport, ContractError>>;
}

export interface AnalysisSessionPort {
  analyzeDependencyGraph(): Promise<Result<DependencyGraphReport, AnalysisError>>;
  scanUnknowns(): Promise<Result<UnknownScanReport, AnalysisError>>;
  dispose(): Promise<void>;
}

export interface AnalysisSessionFactoryPort {
  openAnalysisSession(
    input: OpenWorkspaceAnalysisSessionInput,
  ): Promise<Result<AnalysisSessionPort, AnalysisError>>;
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
}

export type AnalyzeWorkspacePorts = WorkspaceDoctorPort & AnalysisSessionFactoryPort;
