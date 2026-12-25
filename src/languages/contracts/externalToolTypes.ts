import type { LanguageId } from "../../shared/languageId.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { LanguagePortError } from "./portErrorTypes.js";
import type { ProjectUnitDescriptor } from "./projectUnitTypes.js";
import type { RawSymbolReferencesResult } from "./rawAnalysisFacts.js";

export const EXTERNAL_CHECK_CATEGORIES = [
  "lint",
  "security",
  "architecture_rule",
] as const;

export type ExternalCheckCategory = (typeof EXTERNAL_CHECK_CATEGORIES)[number];

export const EXTERNAL_CHECK_TRUST_LEVELS = [
  "static_binary_data_config",
  "executable_repo_config",
] as const;

export type ExternalCheckTrustLevel = (typeof EXTERNAL_CHECK_TRUST_LEVELS)[number];

export type ExternalDiagnosticSeverity = "error" | "warning" | "info";

export interface ExternalDiagnosticItem {
  readonly tool: string;
  readonly category: ExternalCheckCategory;
  readonly ruleId: string;
  readonly severity: ExternalDiagnosticSeverity;
  readonly file: WorkspacePath;
  readonly line: number;
  readonly column?: number;
  readonly message: string;
  readonly fingerprintSeed?: string;
}

export interface ExternalDiagnosticSummary {
  readonly total: number;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
}

export interface ExternalDiagnosticRunResult {
  readonly tool: string;
  readonly toolVersion: string | null;
  readonly category: ExternalCheckCategory;
  readonly trustLevel: ExternalCheckTrustLevel;
  readonly configPath?: WorkspacePath | null;
  readonly configFingerprint?: string | null;
  readonly durationMs: number;
  readonly truncated: boolean;
  readonly diagnostics: readonly ExternalDiagnosticItem[];
  readonly summary: ExternalDiagnosticSummary;
  readonly limitations: readonly string[];
}

export interface ProbeExternalCheckInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyLookupRoots?: readonly string[];
  readonly preferredTool?: string;
  readonly authorizedExecutableConfigTools?: readonly string[] | "all";
}

export interface ExternalCheckProbeResult {
  readonly toolId: string;
  readonly available: boolean;
  readonly version: string | null;
  readonly trustLevel: ExternalCheckTrustLevel;
  readonly requiresExecutableConfigAuth: boolean;
  readonly detectedConfigPath?: WorkspacePath;
  readonly detail: string;
}

export interface RunExternalCheckInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly targetFiles?: readonly WorkspacePath[];
  readonly readonlyLookupRoots?: readonly string[];
  readonly preferredTool?: string;
  readonly executableConfigAuthorized: boolean;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ExternalCheckProviderPort {
  readonly id: string;
  readonly category: ExternalCheckCategory;
  readonly executionTier: "tier1_exec";
  readonly trustLevel: ExternalCheckTrustLevel;
  probe(input: ProbeExternalCheckInput): Promise<ExternalCheckProbeResult>;
  runCheck(
    input: RunExternalCheckInput,
  ): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>>;
}

export type DeadCodeFindingKind =
  | "unused_file"
  | "unused_export"
  | "unused_symbol"
  | "unused_dependency";

export type DeadCodeConfidence = "high" | "medium" | "low";

export interface DeadCodeFinding {
  readonly tool: string;
  readonly kind: DeadCodeFindingKind;
  readonly file: WorkspacePath;
  readonly line?: number;
  readonly symbolName?: string;
  readonly dependencyName?: string;
  readonly confidence: DeadCodeConfidence;
  readonly message: string;
}

export interface DeadCodeScanResult {
  readonly tool: string;
  readonly toolVersion: string | null;
  readonly durationMs: number;
  readonly findings: readonly DeadCodeFinding[];
  readonly limitations: readonly string[];
}

export interface ScanDeadCodeInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly executableConfigAuthorized?: boolean;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface DeadCodeProviderPort {
  readonly id: string;
  readonly executionTier: "tier1_exec";
  readonly trustLevel: ExternalCheckTrustLevel;
  probe(input: ProbeExternalCheckInput): Promise<ExternalCheckProbeResult>;
  scanDeadCode(
    input: ScanDeadCodeInput,
  ): Promise<Result<DeadCodeScanResult, LanguagePortError>>;
}

export const SEMANTIC_PRECISION_LEVELS = [
  "ast_static",
  "compiler_exact",
  "lsp_enhanced",
] as const;

export type SemanticPrecisionLevel = (typeof SEMANTIC_PRECISION_LEVELS)[number];

export interface ProbeSemanticUpgradeInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyLookupRoots?: readonly string[];
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface SemanticUpgradeProbeResult {
  readonly available: boolean;
  readonly precisionLevel: SemanticPrecisionLevel;
  readonly serverName: string | null;
  readonly version: string | null;
  readonly detail: string;
}

export interface FindSemanticReferencesInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly symbolId: string;
  readonly file?: WorkspacePath;
  readonly includeDeclaration?: boolean;
  readonly readonlyLookupRoots?: readonly string[];
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface SemanticUpgradeProviderPort {
  readonly languageId: LanguageId;
  readonly executionTier: "tier1_exec";
  readonly precisionLevel: SemanticPrecisionLevel;
  probe(input: ProbeSemanticUpgradeInput): Promise<SemanticUpgradeProbeResult>;
  findReferences(
    input: FindSemanticReferencesInput,
  ): Promise<Result<RawSymbolReferencesResult, LanguagePortError>>;
}

export interface LanguageTier1Extensions {
  readonly externalChecks?: readonly ExternalCheckProviderPort[];
  readonly deadCode?: DeadCodeProviderPort | null;
  readonly semanticUpgrade?: SemanticUpgradeProviderPort | null;
}
