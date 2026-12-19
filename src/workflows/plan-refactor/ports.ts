import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  DependencyGraphReport,
  TypeDiagnosticsReport,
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
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { AnalysisSnapshotCachePort } from "../shared/analysisSnapshotCachePort.js";
import type { GitEvolutionPort } from "../shared/gitEvolutionPort.js";
import type { SarifIngestionPort } from "../shared/sarifIngestionPort.js";

export interface OpenPlanAnalysisSessionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface PlanWorkspaceDoctorPort {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
  discoverContracts?(
    input: DiscoverContractsInput,
  ): Promise<Result<ContractDiscoveryReport, ContractError>>;
  readonly gitEvolution?: GitEvolutionPort;
  readonly sarifIngestion?: SarifIngestionPort;
}

export interface PlanAnalysisSessionPort {
  readonly supportsBuiltinTypeDiagnostics?: boolean;
  analyzeDependencyGraph(): Promise<Result<DependencyGraphReport, AnalysisError>>;
  scanUnknowns(): Promise<Result<UnknownScanReport, AnalysisError>>;
  collectTypeDiagnostics(): Promise<Result<TypeDiagnosticsReport, AnalysisError>>;
  captureArchitectureFitness(
    precomputedGraph?: DependencyGraphReport,
  ): Promise<Result<ArchitectureFitnessSnapshot, AnalysisError>>;
  discoverRelatedTests(): Promise<
    Result<Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>, AnalysisError>
  >;
  dispose(): Promise<void>;
}

export interface PlanAnalysisSessionFactoryPort {
  openAnalysisSession(
    input: OpenPlanAnalysisSessionInput,
  ): Promise<Result<PlanAnalysisSessionPort, AnalysisError>>;
  readonly analysisSnapshotCache?: AnalysisSnapshotCachePort;
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
  analysisContextFingerprint?(projectUnit: ProjectUnitDescriptor): string | undefined;
}

export type PlanRefactorPorts = PlanWorkspaceDoctorPort & PlanAnalysisSessionFactoryPort;
