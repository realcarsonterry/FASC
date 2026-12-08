import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../shared/languageId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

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

export interface UnifiedDiagnosticsSnapshot {
  readonly languageId: LanguageId;
  readonly projectId: ProjectUnitId;
  readonly analyzer: UnifiedAnalyzerInfo;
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
  readonly entryFile: WorkspacePath;
  readonly name: string;
  readonly category: UnifiedPublicExportCategory;
  readonly signature: string;
  readonly reExportSource: UnifiedPublicApiReExportSource | null;
}

export interface UnifiedAnalyzerConfigFingerprint {
  readonly hash: string;
  readonly options: Readonly<Record<string, unknown>>;
}

export interface UnifiedPublicApiSnapshot {
  readonly schemaVersion: "1.0";
  readonly languageId: LanguageId;
  readonly entryFiles: readonly WorkspacePath[];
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
