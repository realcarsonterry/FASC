import type {
  ProjectConfigSliceSummary,
  RawExternalConsumerSummary,
  RawExternalConsumersSlice,
  RawExternalImportMode,
  RawSliceCycleSymbolEdge,
  RawSliceInternalEdge,
  RawSliceSymbolNode,
  StandardEscapeHatchCategory,
} from "../../../languages/contracts/public.js";
import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { EscapeHatchFinding, FileComplexityMetrics } from "./fitnessTypes.js";
import type { ResidualUnknown, SourcePosition } from "./types.js";

export const DEFAULT_SLICE_MAX_CONSUMERS = 50;
export const MAX_SLICE_MAX_CONSUMERS = 200;

export type SliceSymbolNode = RawSliceSymbolNode;
export type SliceInternalEdge = RawSliceInternalEdge;
export type SliceCycleSymbolEdge = RawSliceCycleSymbolEdge;

export interface SliceCycleContext {
  readonly cycleId: string;
  readonly files: readonly WorkspacePath[];
  readonly symbolEdges: readonly SliceCycleSymbolEdge[];
}

export interface RefactorSliceAdvisorInput {
  readonly file: WorkspacePath;
  readonly symbols: readonly SliceSymbolNode[];
  readonly internalEdges: readonly SliceInternalEdge[];
  readonly cycles: readonly SliceCycleContext[];
}

export interface CohesiveCluster {
  readonly clusterId: string;
  readonly seedSymbols: readonly SymbolId[];
  readonly seedNames: readonly string[];
  readonly exclusivePrivateHelpers: readonly SymbolId[];
  readonly exclusivePrivateHelperNames: readonly string[];
  readonly estimatedLines: number;
  readonly suggestedTargetStem: string;
  readonly rationale: string;
}

export type SharedBottleneckKind = "mutable_module_state" | "shared_private_helper";

export interface SharedStateBottleneck {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly bottleneckKind: SharedBottleneckKind;
  readonly dependentSymbolIds: readonly SymbolId[];
  readonly dependentSymbolNames: readonly string[];
  readonly suggestion: string;
}

export interface CycleBreakHint {
  readonly cycleId: string;
  readonly cycleFiles: readonly WorkspacePath[];
  readonly minimalCutFrom: WorkspacePath;
  readonly minimalCutTo: WorkspacePath;
  readonly edgeKind: "runtime" | "type-only";
  readonly symbolsToExtract: readonly string[];
  readonly suggestion: string;
}

export type SliceClosureRiskSignal =
  | "shared_private_dependency"
  | "mutable_module_state"
  | "top_level_side_effect"
  | "participates_in_cycle"
  | "large_closure";

export interface SliceSymbolEvidenceLocation {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly position: SourcePosition;
}

export interface SliceClosureCandidate {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly position: SourcePosition;
  readonly effectiveLines: number;
  readonly maxComplexity: number;
  readonly internalReferrerIds: readonly SymbolId[];
  readonly internalReferrerNames: readonly string[];
  readonly exclusivePrivateClosure: readonly SymbolId[];
  readonly exclusivePrivateClosureNames: readonly string[];
  readonly sharedPrivateDependencies: readonly SymbolId[];
  readonly sharedPrivateDependencyNames: readonly string[];
  readonly mutableStateDependencies: readonly SymbolId[];
  readonly mutableStateDependencyNames: readonly string[];
  readonly cycleIds: readonly string[];
  readonly estimatedLinesExtracted: number;
  readonly riskSignals: readonly SliceClosureRiskSignal[];
  readonly evidenceLocations: readonly SliceSymbolEvidenceLocation[];
}

export interface RefactorSliceAdvice {
  readonly cohesiveClusters: readonly CohesiveCluster[];
  readonly sharedStateBottlenecks: readonly SharedStateBottleneck[];
  readonly cycleBreakHints: readonly CycleBreakHint[];
  readonly closureCandidates?: readonly SliceClosureCandidate[];
}

export type ExternalImportMode = RawExternalImportMode;
export type ExternalConsumerSummary = RawExternalConsumerSummary;
export type ExternalConsumersSlice = RawExternalConsumersSlice;

export interface SliceEscapeHatchSummary {
  readonly total: number;
  readonly byCategory: Readonly<Record<StandardEscapeHatchCategory, number>>;
  readonly byKind: Readonly<Record<string, number>>;
  readonly findings: readonly EscapeHatchFinding[];
}

export interface TsconfigSliceSummary {
  readonly tsconfigPath: WorkspacePath;
  readonly baseUrl: string | null;
  readonly paths: Readonly<Record<string, readonly string[]>>;
  readonly module: string | null;
  readonly moduleResolution: string | null;
  readonly verbatimModuleSyntax: boolean | null;
  readonly allowImportingTsExtensions: boolean | null;
}

export interface ExtractRefactorSliceInput {
  readonly file: WorkspacePath;
  readonly symbolId?: string;
  readonly maxConsumers?: number;
}

export interface RefactorSliceReport {
  readonly schemaVersion: "1.0";
  readonly file: WorkspacePath;
  readonly focusSymbolId: SymbolId | null;
  readonly complexity: FileComplexityMetrics;
  readonly escapeHatchSummary: SliceEscapeHatchSummary;
  readonly symbols: readonly SliceSymbolNode[];
  readonly internalEdges: readonly SliceInternalEdge[];
  readonly advice: RefactorSliceAdvice;
  readonly externalConsumers: ExternalConsumersSlice;
  readonly projectConfigSummary: ProjectConfigSliceSummary;
  readonly tsconfigSummary?: TsconfigSliceSummary;
  readonly relatedTestFiles: readonly WorkspacePath[];
  readonly unknowns: readonly ResidualUnknown[];
  readonly limitations: readonly string[];
}
