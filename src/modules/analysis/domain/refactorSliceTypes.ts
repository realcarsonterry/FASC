import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  EscapeHatchFinding,
  EscapeHatchKind,
  FileComplexityMetrics,
} from "./fitnessTypes.js";
import type { ResidualUnknown, SourcePosition } from "./types.js";

export const DEFAULT_SLICE_MAX_CONSUMERS = 50;
export const MAX_SLICE_MAX_CONSUMERS = 200;

export interface SliceSymbolNode {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly isExported: boolean;
  readonly isDefaultExport: boolean;
  readonly position: SourcePosition;
  readonly effectiveLines: number;
  readonly maxComplexity: number;
  readonly hasMutableModuleState: boolean;
  readonly hasTopLevelSideEffect: boolean;
}

export interface SliceInternalEdge {
  readonly fromSymbolId: SymbolId;
  readonly toSymbolId: SymbolId;
  readonly kind: "value" | "type";
}

export interface SliceCycleSymbolEdge {
  readonly fromFile: WorkspacePath;
  readonly toFile: WorkspacePath;
  readonly importedSymbols: readonly string[];
  readonly kind: "runtime" | "type-only";
}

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

export interface RefactorSliceAdvice {
  readonly cohesiveClusters: readonly CohesiveCluster[];
  readonly sharedStateBottlenecks: readonly SharedStateBottleneck[];
  readonly cycleBreakHints: readonly CycleBreakHint[];
}

export type ExternalImportMode =
  | "named"
  | "default"
  | "namespace"
  | "type_only"
  | "export_star";

export interface ExternalConsumerSummary {
  readonly file: WorkspacePath;
  readonly importModes: readonly ExternalImportMode[];
  readonly referencedExports: readonly string[];
}

export interface ExternalConsumersSlice {
  readonly totalConsumers: number;
  readonly maxConsumers: number;
  readonly truncated: boolean;
  readonly items: readonly ExternalConsumerSummary[];
}

export interface SliceEscapeHatchSummary {
  readonly total: number;
  readonly byKind: Readonly<Record<EscapeHatchKind, number>>;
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
  readonly tsconfigSummary: TsconfigSliceSummary;
  readonly relatedTestFiles: readonly WorkspacePath[];
  readonly unknowns: readonly ResidualUnknown[];
  readonly limitations: readonly string[];
}
