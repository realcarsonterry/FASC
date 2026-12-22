import type { GraphGranularity, LanguageId, ProjectUnitId } from "../../shared/languageId.js";
import type { SymbolId, SymbolKind } from "../../shared/symbolId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ProjectConfigSliceSummary,
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
} from "./unifiedModelTypes.js";

export type RawDependencyEdgeKind = "runtime" | "type-only";

export type ImportForm = "static" | "dynamic" | "require" | "re-export";

export type GraphView = "facts" | "files" | "runtime" | "packages";

export interface ImportDetail {
  readonly form: ImportForm;
  readonly sideEffectOnly: boolean;
  readonly relativeDepth?: number;
  readonly position: UnifiedSourcePosition;
}

export interface RawFileDependencyFact {
  readonly from: WorkspacePath;
  readonly to: WorkspacePath;
  readonly kind: RawDependencyEdgeKind;
  readonly detail?: ImportDetail;
}

export interface RawPackageDependencyFact {
  readonly fromPackage: string;
  readonly toPackage: string;
  readonly sourceFile: WorkspacePath;
  readonly detail?: ImportDetail;
}

export interface RawAnalyzedFileFact {
  readonly path: WorkspacePath;
  readonly effectiveLines: number;
  readonly isTestFile: boolean;
  readonly packageId?: string;
}

export interface RawProjectAnalysisFacts {
  readonly languageId: LanguageId;
  readonly projectId: ProjectUnitId;
  readonly graphGranularity: GraphGranularity;
  readonly files: readonly RawAnalyzedFileFact[];
  readonly dependencies: readonly RawFileDependencyFact[];
  readonly packageDependencies?: readonly RawPackageDependencyFact[];
  readonly unknowns: readonly UnifiedResidualUnknown[];
  readonly escapeHatches: readonly UnifiedEscapeHatchFinding[];
  readonly fileComplexity: readonly UnifiedFileComplexityMetrics[];
  readonly relatedTestsByFile: Readonly<Record<string, readonly WorkspacePath[]>>;
  readonly limitations: readonly string[];
}

export interface RawSymbolSummary {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly ownerName?: string;
  readonly kind: SymbolKind;
  readonly file: WorkspacePath;
  readonly isExported: boolean;
  readonly isDefaultExport: boolean;
  readonly position: UnifiedSourcePosition;
}

export type RawReferenceKind = "import" | "type" | "value" | "export";

export interface RawSymbolReferenceLocation {
  readonly file: WorkspacePath;
  readonly position: UnifiedSourcePosition;
  readonly kind: RawReferenceKind;
  readonly isDefinition: boolean;
  readonly preview: string;
}

export interface RawSymbolReferencesResult {
  readonly symbol: RawSymbolSummary;
  readonly references: readonly RawSymbolReferenceLocation[];
}

export interface RawKnownCycleRef {
  readonly id: string;
  readonly files: readonly WorkspacePath[];
}

export interface RawSliceSymbolNode {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly ownerName?: string;
  readonly kind: SymbolKind;
  readonly isExported: boolean;
  readonly isDefaultExport: boolean;
  readonly position: UnifiedSourcePosition;
  readonly effectiveLines: number;
  readonly maxComplexity: number;
  readonly hasMutableModuleState: boolean;
  readonly hasTopLevelSideEffect: boolean;
}

export interface RawSliceInternalEdge {
  readonly fromSymbolId: SymbolId;
  readonly toSymbolId: SymbolId;
  readonly kind: "value" | "type";
}

export interface RawSliceCycleSymbolEdge {
  readonly fromFile: WorkspacePath;
  readonly toFile: WorkspacePath;
  readonly importedSymbols: readonly string[];
  readonly kind: RawDependencyEdgeKind;
}

export type RawExternalImportMode =
  | "named"
  | "default"
  | "namespace"
  | "type_only"
  | "export_star"
  | "module_import"
  | "wildcard";

export interface RawExternalConsumerSummary {
  readonly file: WorkspacePath;
  readonly importModes: readonly RawExternalImportMode[];
  readonly referencedExports: readonly string[];
}

export interface RawExternalConsumersSlice {
  readonly totalConsumers: number;
  readonly maxConsumers: number;
  readonly truncated: boolean;
  readonly items: readonly RawExternalConsumerSummary[];
}

export interface RawSliceFacts {
  readonly file: WorkspacePath;
  readonly focusSymbolId: SymbolId | null;
  readonly complexity: UnifiedFileComplexityMetrics;
  readonly escapeHatches: readonly UnifiedEscapeHatchFinding[];
  readonly symbols: readonly RawSliceSymbolNode[];
  readonly internalEdges: readonly RawSliceInternalEdge[];
  readonly cycleSymbolEdges: readonly RawSliceCycleSymbolEdge[];
  readonly externalConsumers: RawExternalConsumersSlice;
  readonly projectConfigSummary: ProjectConfigSliceSummary;
  readonly relatedTestFiles: readonly WorkspacePath[];
  readonly unknowns: readonly UnifiedResidualUnknown[];
  readonly limitations: readonly string[];
}

export interface SyntaxCheckFileInput {
  readonly file: WorkspacePath;
  readonly content: string;
}

export interface SyntaxCheckDiagnostic {
  readonly file: WorkspacePath;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export type SyntaxCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly diagnostics: readonly SyntaxCheckDiagnostic[] };

export interface ProjectTestCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly display: string;
  readonly cwdAbs: string;
  readonly runnerLabel: string;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly extraAllowedEnvKeys?: readonly string[];
}

export type ProjectTestCommandResolution =
  | { readonly kind: "command"; readonly spec: ProjectTestCommandSpec }
  | {
      readonly kind: "skipped";
      readonly reasonCode: "NO_TEST_RUNNER" | "DEFAULT_PLACEHOLDER" | "TOOL_NOT_AVAILABLE";
      readonly message: string;
    }
  | {
      readonly kind: "inconclusive";
      readonly reasonCode: "INVALID_PROJECT_MANIFEST" | "TEST_RUNNER_UNAVAILABLE";
      readonly message: string;
    };
