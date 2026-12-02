import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { SourcePosition } from "./types.js";

export const DEFAULT_SYMBOL_LIST_LIMIT = 100;
export const MAX_SYMBOL_LIST_LIMIT = 500;

export interface SymbolSummary {
  readonly symbolId: SymbolId;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly file: WorkspacePath;
  readonly isExported: boolean;
  readonly isDefaultExport: boolean;
  readonly position: SourcePosition;
}

export interface ListSymbolsInput {
  readonly file?: WorkspacePath;
  readonly kind?: SymbolKind;
  readonly exportedOnly?: boolean;
  readonly offset?: number;
  readonly limit?: number;
}

export interface SymbolListReport {
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly items: readonly SymbolSummary[];
}

export type ReferenceKind = "import" | "type" | "value" | "export";

export interface FindReferencesInput {
  readonly symbolId: string;
  readonly includeDeclaration?: boolean;
}

export interface SymbolReferenceLocation {
  readonly file: WorkspacePath;
  readonly position: SourcePosition;
  readonly kind: ReferenceKind;
  readonly isDefinition: boolean;
  readonly preview: string;
}

export interface SymbolReferencesReport {
  readonly symbol: SymbolSummary;
  readonly total: number;
  readonly references: readonly SymbolReferenceLocation[];
}

export type PublicExportCategory = "value" | "type" | "value-and-type";

export interface PublicApiReExportSource {
  readonly fromFile: WorkspacePath | null;
  readonly externalSpecifier: string | null;
  readonly originalName: string;
}

export interface PublicApiExportEntry {
  readonly entryFile: WorkspacePath;
  readonly name: string;
  readonly category: PublicExportCategory;
  readonly signature: string;
  readonly reExportSource: PublicApiReExportSource | null;
}

export interface PublicApiCompilerOptionsSnapshot {
  readonly target: string | null;
  readonly module: string | null;
  readonly moduleResolution: string | null;
  readonly jsx: string | null;
  readonly lib: readonly string[];
  readonly strict: boolean | null;
  readonly noImplicitAny: boolean | null;
  readonly strictNullChecks: boolean | null;
  readonly strictFunctionTypes: boolean | null;
  readonly strictBindCallApply: boolean | null;
  readonly strictPropertyInitialization: boolean | null;
  readonly noUncheckedIndexedAccess: boolean | null;
  readonly exactOptionalPropertyTypes: boolean | null;
  readonly noImplicitOverride: boolean | null;
  readonly useUnknownInCatchVariables: boolean | null;
  readonly verbatimModuleSyntax: boolean | null;
  readonly isolatedModules: boolean | null;
  readonly allowImportingTsExtensions: boolean | null;
  readonly esModuleInterop: boolean | null;
  readonly resolveJsonModule: boolean | null;
  readonly skipLibCheck: boolean | null;
}

export interface PublicApiCompilerFingerprint {
  readonly hash: string;
  readonly options: PublicApiCompilerOptionsSnapshot;
}

export interface CapturePublicApiInput {
  readonly entryFiles?: readonly WorkspacePath[];
}

export interface PublicApiSnapshot {
  readonly schemaVersion: "1.0";
  readonly entryFiles: readonly WorkspacePath[];
  readonly typeScriptVersion: string;
  readonly compilerOptionsFingerprint: PublicApiCompilerFingerprint;
  readonly exportCount: number;
  readonly exports: readonly PublicApiExportEntry[];
}

export type DiagnosticCategory = "error" | "warning" | "suggestion" | "message";

export interface TypeDiagnostic {
  readonly code: number;
  readonly category: DiagnosticCategory;
  readonly message: string;
  readonly file: WorkspacePath | null;
  readonly position: SourcePosition | null;
}

export interface TypeDiagnosticsSummary {
  readonly total: number;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly suggestionCount: number;
  readonly messageCount: number;
}

export interface TypeDiagnosticsReport {
  readonly summary: TypeDiagnosticsSummary;
  readonly diagnostics: readonly TypeDiagnostic[];
}
