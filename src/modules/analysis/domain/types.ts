import type {
  GraphView,
  ImportDetail,
  ImportForm,
  RawDependencyEdgeKind,
  UnifiedSourcePosition,
  UnifiedUnknownCategory,
  UnifiedUnknownSeverity,
} from "../../../languages/contracts/public.js";
import type { GraphGranularity, ProjectUnitId } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export type { GraphView, ImportDetail, ImportForm };

export const HOTSPOT_SCORE_FORMULA =
  "round2(effectiveLines * 0.1 + fanIn * 3 + fanOut * 2 + (inCycle ? 10 : 0))";

export type DependencyEdgeKind = RawDependencyEdgeKind;

export interface DependencyEdge {
  readonly from: WorkspacePath;
  readonly to: WorkspacePath;
  readonly kind: DependencyEdgeKind;
  readonly detail?: ImportDetail;
  readonly edgeKinds?: readonly DependencyEdgeKind[];
}

export interface SelfLoopEvidence {
  readonly file: WorkspacePath;
  readonly edgeCount: number;
  readonly runtimeEdgeCount: number;
  readonly typeOnlyEdgeCount: number;
  readonly nestedInCycleId?: string;
}

export interface PackageDependencyEdge {
  readonly fromPackage: string;
  readonly toPackage: string;
  readonly sourceFiles: readonly WorkspacePath[];
  readonly edgeCount: number;
  readonly projectId?: ProjectUnitId;
}

export interface FileToPackageDependencyEdge {
  readonly sourceFile: WorkspacePath;
  readonly fromPackage: string;
  readonly toPackage: string;
  readonly detail?: ImportDetail;
  readonly projectId?: ProjectUnitId;
}

export interface DependencyCycle {
  readonly id: string;
  readonly files: readonly WorkspacePath[];
  readonly packages?: readonly string[];
  readonly isSelfLoop: boolean;
  readonly edgeCount: number;
  readonly runtimeEdgeCount: number;
  readonly typeOnlyEdgeCount: number;
}

export interface FileMetrics {
  readonly path: WorkspacePath;
  readonly fanIn: number;
  readonly fanOut: number;
  readonly runtimeFanIn: number;
  readonly runtimeFanOut: number;
  readonly effectiveLines: number;
  readonly inCycle: boolean;
  readonly hotspotScore: number;
}

export interface DependencyGraphSummary {
  readonly fileCount: number;
  readonly edgeCount: number;
  readonly runtimeEdgeCount: number;
  readonly typeOnlyEdgeCount: number;
  readonly cycleCount: number;
  readonly filesInCyclesCount: number;
}

export interface DependencyGraphReport {
  readonly graphGranularity: GraphGranularity;
  readonly view?: GraphView;
  readonly hotspotFormula: string;
  readonly summary: DependencyGraphSummary;
  readonly edges: readonly DependencyEdge[];
  readonly cycles: readonly DependencyCycle[];
  readonly selfLoops?: readonly SelfLoopEvidence[];
  readonly packageEdges?: readonly PackageDependencyEdge[];
  readonly fileToPackageEdges?: readonly FileToPackageDependencyEdge[];
  readonly fileLevelImpactIncomplete?: boolean;
  readonly files: readonly FileMetrics[];
  readonly hotspots: readonly FileMetrics[];
}

export type UnknownCategory =
  | UnifiedUnknownCategory
  | "eval_call"
  | "new_function"
  | "explicit_any";

export type UnknownSeverity = UnifiedUnknownSeverity;

export type SourcePosition = UnifiedSourcePosition;

export interface ResidualUnknown {
  readonly id: string;
  readonly category: UnknownCategory;
  readonly rawCategory?: string;
  readonly severity: UnknownSeverity;
  readonly file: WorkspacePath;
  readonly position: SourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}

export interface UnknownAggregateGroup {
  readonly category: UnknownCategory;
  readonly directory: string;
  readonly severity: UnknownSeverity;
  readonly count: number;
  readonly sampleIds: readonly string[];
}

export interface UnknownsProjectionOptions {
  readonly unknownsLimit?: number;
  readonly onlyBlocking?: boolean;
}

export interface UnknownScanSummary {
  readonly total: number;
  readonly bySeverity: Readonly<Record<UnknownSeverity, number>>;
  readonly byCategory: Readonly<Record<UnknownCategory, number>>;
  readonly totalCount?: number;
  readonly matchedCount?: number;
  readonly returnedCount?: number;
  readonly truncatedCount?: number;
  readonly byDirectory?: Readonly<Record<string, number>>;
  readonly groups?: readonly UnknownAggregateGroup[];
}

export interface UnknownScanReport {
  readonly summary: UnknownScanSummary;
  readonly items: readonly ResidualUnknown[];
  readonly limitations: readonly string[];
}
