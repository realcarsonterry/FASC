import type {
  DeadCodeProviderPort,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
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
import type { LanguageId } from "../../shared/languageId.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { AnalysisSnapshotCachePort } from "../shared/analysisSnapshotCachePort.js";
import type { GitEvolutionPort } from "../shared/gitEvolutionPort.js";
import type { SarifIngestionPort } from "../shared/sarifIngestionPort.js";

export interface OpenAssessSessionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface AssessAnalysisSessionPort {
  analyzeDependencyGraph(): Promise<Result<DependencyGraphReport, AnalysisError>>;
  scanUnknowns(): Promise<Result<UnknownScanReport, AnalysisError>>;
  captureArchitectureFitness(
    precomputedGraph?: DependencyGraphReport,
  ): Promise<Result<ArchitectureFitnessSnapshot, AnalysisError>>;
  discoverRelatedTests(): Promise<
    Result<Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>, AnalysisError>
  >;
  dispose(): Promise<void>;
}

export interface AssessArchitecturePorts {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
  openAnalysisSession(
    input: OpenAssessSessionInput,
  ): Promise<Result<AssessAnalysisSessionPort, AnalysisError>>;
  discoverContracts?(
    input: DiscoverContractsInput,
  ): Promise<Result<ContractDiscoveryReport, ContractError>>;
  readonly gitEvolution?: GitEvolutionPort;
  readonly sarifIngestion?: SarifIngestionPort;
  readonly analysisSnapshotCache?: AnalysisSnapshotCachePort;
  getDeadCodeProvider?(languageId: LanguageId): DeadCodeProviderPort | null;
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
  analysisContextFingerprint?(projectUnit: ProjectUnitDescriptor): string | undefined;
}
