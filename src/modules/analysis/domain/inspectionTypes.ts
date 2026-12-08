import type {
  CaptureUnifiedPublicApiInput,
  RawReferenceKind,
  RawSymbolReferenceLocation,
  RawSymbolSummary,
  UnifiedAnalyzerConfigFingerprint,
  UnifiedAnalyzerInfo,
  UnifiedDiagnostic,
  UnifiedDiagnosticCategory,
  UnifiedDiagnosticsSnapshot,
  UnifiedDiagnosticsSummary,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiReExportSource,
  UnifiedPublicApiSnapshot,
  UnifiedPublicExportCategory,
} from "../../../languages/contracts/public.js";
import type { SymbolKind } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export const DEFAULT_SYMBOL_LIST_LIMIT = 100;
export const MAX_SYMBOL_LIST_LIMIT = 500;

export type SymbolSummary = RawSymbolSummary;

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

export type ReferenceKind = RawReferenceKind;

export interface FindReferencesInput {
  readonly symbolId: string;
  readonly includeDeclaration?: boolean;
}

export type SymbolReferenceLocation = RawSymbolReferenceLocation;

export interface SymbolReferencesReport {
  readonly symbol: SymbolSummary;
  readonly total: number;
  readonly references: readonly SymbolReferenceLocation[];
}

export type PublicExportCategory = UnifiedPublicExportCategory;
export type PublicApiReExportSource = UnifiedPublicApiReExportSource;
export type PublicApiExportEntry = UnifiedPublicApiExportEntry;
export type PublicApiAnalyzerInfo = UnifiedAnalyzerInfo;
export type PublicApiConfigFingerprint = UnifiedAnalyzerConfigFingerprint;
export type CapturePublicApiInput = CaptureUnifiedPublicApiInput;
export type PublicApiSnapshot = UnifiedPublicApiSnapshot;

export type DiagnosticCategory = UnifiedDiagnosticCategory;
export type TypeDiagnostic = UnifiedDiagnostic;
export type TypeDiagnosticsSummary = UnifiedDiagnosticsSummary;
export type TypeDiagnosticsReport = UnifiedDiagnosticsSnapshot;
