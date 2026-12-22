import type {
  GraphView,
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  RawProjectAnalysisFacts,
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
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { AnalysisSnapshotCachePort } from "../shared/analysisSnapshotCachePort.js";
import type { PreflightPlanPorts } from "../shared/verificationPreflightPlan.js";

export interface OpenWorkspaceAnalysisSessionInput {
  readonly targetPath: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface WorkspaceDoctorPort extends PreflightPlanPorts {
  inspectWorkspace(
    input: InspectWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkspaceError>>;
  listCapabilityMatrices?(): readonly LanguageCapabilityMatrix[];
  discoverContracts?(
    input: DiscoverContractsInput,
  ): Promise<Result<ContractDiscoveryReport, ContractError>>;
}

export interface AnalysisSessionPort {
  analyzeDependencyGraph(view?: GraphView): Promise<Result<DependencyGraphReport, AnalysisError>>;
  extractRawFacts?(): Promise<Result<RawProjectAnalysisFacts, AnalysisError>>;
  scanUnknowns(): Promise<Result<UnknownScanReport, AnalysisError>>;
  captureArchitectureFitness?(
    precomputedGraph?: DependencyGraphReport,
  ): Promise<Result<ArchitectureFitnessSnapshot, AnalysisError>>;
  discoverRelatedTests?(): Promise<
    Result<Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>, AnalysisError>
  >;
  dispose(): Promise<void>;
}

export interface AnalysisSessionFactoryPort {
  openAnalysisSession(
    input: OpenWorkspaceAnalysisSessionInput,
  ): Promise<Result<AnalysisSessionPort, AnalysisError>>;
  readonly analysisSnapshotCache?: AnalysisSnapshotCachePort;
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
  /**
   * Language-owned fingerprint of every input that changes produced facts (for example
   * normalized Go build conditions plus the selection rule version). Callers must fold
   * it into snapshot cache keys so different language contexts never cross-read.
   */
  analysisContextFingerprint?(projectUnit: ProjectUnitDescriptor): string | undefined;
}

export type AnalyzeWorkspacePorts = WorkspaceDoctorPort & AnalysisSessionFactoryPort;
