import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../shared/languageId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApiCoverage, ResolvedApiScope } from "./apiScopeTypes.js";
import type {
  PublicExportIdentity,
  UnifiedPublicApiIdentityVersion,
} from "./publicApiIdentity.js";

export interface UnifiedSourcePosition {
  readonly line: number;
  readonly column: number;
}

export const STANDARD_ESCAPE_HATCH_CATEGORIES = [
  "type_bypass",
  "checker_suppression",
  "linter_suppression",
  "unsafe_cast",
  "swallowed_error",
] as const;

export type StandardEscapeHatchCategory = (typeof STANDARD_ESCAPE_HATCH_CATEGORIES)[number];

export interface UnifiedEscapeHatchFinding {
  readonly category: StandardEscapeHatchCategory;
  readonly rawKind: string;
  readonly file: WorkspacePath;
  readonly position: UnifiedSourcePosition;
  readonly detail: string;
}

export interface UnifiedFileComplexityMetrics {
  readonly file: WorkspacePath;
  readonly effectiveLines: number;
  readonly maxFunctionLines: number;
  readonly maxFunctionLinesName: string | null;
  readonly maxFunctionLinesLine: number | null;
  readonly maxCyclomaticComplexity: number;
  readonly maxComplexityFunctionName: string | null;
  readonly maxComplexityFunctionLine: number | null;
}

export type UnifiedDiagnosticCategory = "error" | "warning" | "suggestion" | "message";

export interface UnifiedDiagnostic {
  readonly code: string | number;
  readonly category: UnifiedDiagnosticCategory;
  readonly message: string;
  readonly file: WorkspacePath | null;
  readonly position: UnifiedSourcePosition | null;
  readonly source?: string;
}

export interface UnifiedDiagnosticsSummary {
  readonly total: number;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly suggestionCount: number;
  readonly messageCount: number;
}

export interface UnifiedAnalyzerInfo {
  readonly name: string;
  readonly version: string;
}

export type DiagnosticToolchainSource = "builtin" | "local_tsc" | "external_toolchain";

export interface DiagnosticsComparabilityContext {
  readonly toolchainSource: DiagnosticToolchainSource;
  readonly analyzerName: string;
  readonly analyzerVersion: string;
  readonly configFingerprintHash: string | null;
  readonly dependencyContextHash: string | null;
}

export interface UnifiedDiagnosticsSnapshot {
  readonly languageId: LanguageId;
  readonly projectId: ProjectUnitId;
  readonly analyzer: UnifiedAnalyzerInfo;
  readonly comparability?: DiagnosticsComparabilityContext;
  readonly summary: UnifiedDiagnosticsSummary;
  readonly diagnostics: readonly UnifiedDiagnostic[];
}

export type UnifiedPublicExportCategory =
  | "value"
  | "type"
  | "value-and-type"
  | "callable"
  | "constant";

export interface UnifiedPublicApiReExportSource {
  readonly fromFile: WorkspacePath | null;
  readonly externalSpecifier: string | null;
  readonly originalName: string;
}

export interface UnifiedPublicApiExportEntry {
  /** Locating information only — never part of the logical identity. */
  readonly entryFile: WorkspacePath;
  /** Exported alias as seen by a consumer (display name). */
  readonly name: string;
  readonly category: UnifiedPublicExportCategory;
  /** Human-readable signature. Never used for equality. */
  readonly signature: string;
  /**
   * Canonical comparison representation owned by the language pack.
   * `null` means the language pack could not prove a determinate canonical form;
   * the comparator must then refuse to compare instead of falling back to text.
   */
  readonly comparisonSignature: string | null;
  /** Stable reason when `comparisonSignature` is `null`. */
  readonly comparisonIndeterminateReason: string | null;
  readonly identity: PublicExportIdentity;
  readonly reExportSource: UnifiedPublicApiReExportSource | null;
}

export interface UnifiedAnalyzerConfigFingerprint {
  readonly hash: string;
  readonly options: Readonly<Record<string, unknown>>;
}

export interface UnifiedPublicApiSnapshot {
  readonly schemaVersion: "3.0";
  readonly identityVersion: UnifiedPublicApiIdentityVersion;
  /**
   * Fingerprint of the resolved LOGICAL protection scope (never the physical file
   * list), so adding source files inside an already protected scope stays comparable.
   */
  readonly scopeFingerprint: string;
  readonly languageId: LanguageId;
  /** Locating information only — the logical scope lives in `scope.logicalEntries`. */
  readonly entryFiles: readonly WorkspacePath[];
  /** Frozen logical protection scope this snapshot was captured under. */
  readonly scope: ResolvedApiScope;
  /** Honest disclosure of what the resolved scope does and does not protect. */
  readonly coverage: ApiCoverage;
  readonly analyzer: UnifiedAnalyzerInfo;
  readonly configFingerprint: UnifiedAnalyzerConfigFingerprint;
  readonly exportCount: number;
  readonly exports: readonly UnifiedPublicApiExportEntry[];
}

export const UNIFIED_UNKNOWN_CATEGORIES = [
  "dynamic_import",
  "dynamic_execution",
  "metaprogramming",
  "unresolved_import",
  "type_bypass",
  "unsupported_syntax",
  "cross_language_boundary",
] as const;

export type UnifiedUnknownCategory = (typeof UNIFIED_UNKNOWN_CATEGORIES)[number];

export type UnifiedUnknownSeverity = "blocking" | "warning" | "info";

export interface UnifiedResidualUnknown {
  readonly id: string;
  readonly category: UnifiedUnknownCategory;
  readonly rawCategory?: string;
  readonly severity: UnifiedUnknownSeverity;
  readonly file: WorkspacePath;
  readonly position: UnifiedSourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}

export interface ProjectConfigSliceSummary {
  readonly languageId: LanguageId;
  readonly projectId: ProjectUnitId;
  readonly rootPath: ProjectRootPath;
  readonly configFiles: readonly WorkspacePath[];
  readonly moduleResolutionStyle: string | null;
  readonly languageMetadata?: Readonly<Record<string, unknown>>;
}
