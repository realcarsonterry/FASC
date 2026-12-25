import type {
  ExecutionTier,
  LanguageId,
  ProjectRootPath,
  ProjectUnitId,
} from "../../shared/languageId.js";
import type { Result } from "../../shared/result.js";
import type { SymbolKind } from "../../shared/symbolId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApiScopeRequest, ResolvedApiScope } from "./apiScopeTypes.js";
import type { LanguageCapabilityMatrix } from "./capabilityTypes.js";
import type { LanguageTier1Extensions } from "./externalToolTypes.js";
import type { LanguagePortError } from "./portErrorTypes.js";
import type { ProjectUnitDescriptor } from "./projectUnitTypes.js";
import type {
  ProjectTestCommandResolution,
  RawKnownCycleRef,
  RawProjectAnalysisFacts,
  RawSliceFacts,
  RawSymbolReferencesResult,
  RawSymbolSummary,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
} from "./rawAnalysisFacts.js";
import type {
  ExtractFunctionTransformPlan,
  PlanExtractFunctionInput,
} from "./extractTransformTypes.js";
import type {
  ApplyTransformPlanInput,
  MoveSymbolTransformPlan,
  PlanMoveSymbolInput,
  PlanRenameSymbolInput,
  RefactoringError,
  RenameSymbolTransformPlan,
  TransformReceipt,
} from "./transformTypes.js";
import type {
  UnifiedDiagnosticsSnapshot,
  UnifiedPublicApiSnapshot,
} from "./unifiedModelTypes.js";

export interface ProjectDetectionHints {
  readonly preferredProjectId?: ProjectUnitId;
  readonly explicitConfigPath?: WorkspacePath;
}

export interface ProjectDetectionBoundary {
  readonly workspaceRootAbs: string;
  readonly hints?: ProjectDetectionHints;
}

export interface ProjectDetectorPort {
  readonly languageId: LanguageId;
  readonly executionTier: "tier0_static";
  detectProjects(
    boundary: ProjectDetectionBoundary,
  ): Promise<Result<readonly ProjectUnitDescriptor[], LanguagePortError>>;
}

export interface OpenLanguageSessionInput {
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface ExtractSliceFactsInput {
  readonly file: WorkspacePath;
  readonly symbolId?: string;
  readonly maxConsumers?: number;
  readonly knownCycles?: readonly RawKnownCycleRef[];
}

export interface ListRawSymbolsInput {
  readonly file?: WorkspacePath;
  readonly kind?: SymbolKind;
  readonly exportedOnly?: boolean;
}

export interface FindRawReferencesInput {
  readonly symbolId: string;
  readonly includeDeclaration?: boolean;
}

export interface CaptureUnifiedPublicApiInput {
  /**
   * Legacy / explicit entry selection. Mutually exclusive with `scope`; supplying both is a
   * parameter conflict and is rejected.
   */
  readonly entryFiles?: readonly WorkspacePath[];
  /** Protection-scope request (`auto` when omitted). */
  readonly scope?: ApiScopeRequest;
  /**
   * INTERNAL ONLY — produced by a baseline capture and never accepted from a client.
   * A candidate capture must re-resolve inside this frozen logical scope so deleting an
   * entry or shrinking `exports` can never silently approve itself.
   */
  readonly frozenScope?: ResolvedApiScope;
}

export interface LanguageAnalysisFactsSession {
  readonly languageId: LanguageId;
  readonly projectId: ProjectUnitId;
  extractProjectFacts(): Promise<Result<RawProjectAnalysisFacts, LanguagePortError>>;
  extractSliceFacts(input: ExtractSliceFactsInput): Promise<Result<RawSliceFacts, LanguagePortError>>;
  listSymbols(
    input?: ListRawSymbolsInput,
  ): Promise<Result<readonly RawSymbolSummary[], LanguagePortError>>;
  findReferences(
    input: FindRawReferencesInput,
  ): Promise<Result<RawSymbolReferencesResult, LanguagePortError>>;
  capturePublicApi(
    input?: CaptureUnifiedPublicApiInput,
  ): Promise<Result<UnifiedPublicApiSnapshot, LanguagePortError>>;
  collectBuiltinTypeDiagnostics?(): Promise<Result<UnifiedDiagnosticsSnapshot, LanguagePortError>>;
  dispose(): Promise<void> | void;
}

export interface StaticAnalysisProviderPort {
  readonly languageId: LanguageId;
  readonly executionTier: "tier0_static";
  /**
   * Stable fingerprint of every language-owned input that changes the produced facts
   * (for example normalized build conditions plus the selection rule version).
   * Consumers must fold it into read-cache and snapshot-cache keys so two runs with
   * different language context can never cross-read each other.
   */
  readonly factContextFingerprint?: string;
  openSession(
    input: OpenLanguageSessionInput,
  ): Promise<Result<LanguageAnalysisFactsSession, LanguagePortError>>;
}

export interface SyntaxAndPatchSupportPort {
  readonly languageId: LanguageId;
  readonly executionTier: "tier0_static";
  verifyWrittenSyntax(files: readonly SyntaxCheckFileInput[]): Promise<SyntaxCheckResult>;
  isTestFilePath(filePath: WorkspacePath, projectRoot: ProjectRootPath): boolean;
  isManagedSourceFile(filePath: WorkspacePath): boolean;
  getIgnoredScanDirs(): readonly string[];
}

export interface ToolchainProbeItem {
  readonly available: boolean;
  readonly toolName: string | null;
  readonly version: string | null;
  readonly detail: string;
}

export interface RuntimeToolchainAvailability {
  readonly typecheck: ToolchainProbeItem;
  readonly projectTests: ToolchainProbeItem;
}

export interface ProbeToolchainInput {
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyLookupRoots?: readonly string[];
}

export interface CollectTypeDiagnosticsInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyLookupRoots?: readonly string[];
  readonly dependencyContextHash?: string | null;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface LocalToolchainStaticInfo {
  readonly detected: boolean;
  readonly toolName: string;
  readonly version: string | null;
  readonly entryLabel: string | null;
  readonly detail: string;
}

export interface ResolveTestCommandInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly readonlyLookupRoots?: readonly string[];
}

export interface VerificationProviderPort {
  readonly languageId: LanguageId;
  readonly typecheckTier: ExecutionTier;
  readonly projectTestsTier: ExecutionTier;
  probeToolchain(input: ProbeToolchainInput): Promise<RuntimeToolchainAvailability>;
  inspectLocalToolchainStatic?(input: ProbeToolchainInput): Promise<LocalToolchainStaticInfo | null>;
  collectTypeDiagnostics(
    input: CollectTypeDiagnosticsInput,
  ): Promise<Result<UnifiedDiagnosticsSnapshot, LanguagePortError>>;
  resolveTestCommand(input: ResolveTestCommandInput): Promise<ProjectTestCommandResolution>;
  describeLockBehaviorTestRequirement(projectUnit: ProjectUnitDescriptor): string;
}

export type WorktreeDependencyStrategyMode = "none" | "readonly-fallback" | "explicit-install";

export type DependencyCapabilityStatus =
  | "available"
  | "partial"
  | "unavailable"
  | "requires_authorization";

export interface DependencyCapabilityEntry {
  readonly status: DependencyCapabilityStatus;
  readonly detail: string;
}

export interface WorktreeDependencyCapabilities {
  readonly staticResolution: DependencyCapabilityEntry;
  readonly runtimeResolution: DependencyCapabilityEntry;
  readonly isolatedRecovery: DependencyCapabilityEntry;
}

export type DependencyLookupSourceKind =
  | "project_node_modules"
  | "repo_node_modules"
  | "ancestor_monorepo_node_modules"
  | "pnpm_hoisted_store"
  | "python_venv"
  | "go_mod_cache"
  | "go_build_cache"
  | "worktree_isolated_install";

export interface DependencyLookupSource {
  readonly kind: DependencyLookupSourceKind;
  readonly label: string;
  readonly readOnly: boolean;
  readonly viaLink?: boolean;
}

export interface ResolveWorktreeDependencyInput {
  readonly strategy: WorktreeDependencyStrategyMode;
  readonly canonicalRepoRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
}

export interface WorktreeDependencyContextSummary {
  readonly strategy: WorktreeDependencyStrategyMode;
  readonly readonlyLookupRoots: readonly string[];
  readonly envOverrides: Readonly<Record<string, string>>;
  readonly installCommand?: {
    readonly command: string;
    readonly args: readonly string[];
    readonly display: string;
    readonly cwdAbs: string;
  };
  readonly capabilities?: WorktreeDependencyCapabilities;
  readonly lookupSources?: readonly DependencyLookupSource[];
  readonly limitations: readonly string[];
}

export interface WorktreeDependencyProviderPort {
  readonly languageId: LanguageId;
  readonly executionTier: ExecutionTier;
  resolveDependencyContext(
    input: ResolveWorktreeDependencyInput,
  ): Promise<Result<WorktreeDependencyContextSummary, LanguagePortError>>;
}

export interface NativeTransformProviderPort {
  readonly languageId: LanguageId;
  readonly executionTier: ExecutionTier;
  planMoveSymbol(
    input: PlanMoveSymbolInput,
  ): Promise<Result<MoveSymbolTransformPlan, RefactoringError>>;
  planRenameSymbol(
    input: PlanRenameSymbolInput,
  ): Promise<Result<RenameSymbolTransformPlan, RefactoringError>>;
  planExtractFunction?(
    input: PlanExtractFunctionInput,
  ): Promise<Result<ExtractFunctionTransformPlan, RefactoringError>>;
  applyTransformPlan(
    input: ApplyTransformPlanInput,
  ): Promise<Result<TransformReceipt, RefactoringError>>;
}

export interface LanguageAdapter {
  readonly languageId: LanguageId;
  readonly capabilities: LanguageCapabilityMatrix;
  readonly detector: ProjectDetectorPort;
  readonly analysis: StaticAnalysisProviderPort;
  readonly syntaxAndPatch: SyntaxAndPatchSupportPort;
  readonly verification: VerificationProviderPort;
  readonly worktreeDependency?: WorktreeDependencyProviderPort | null;
  readonly nativeTransform: NativeTransformProviderPort | null;
  readonly tier1Extensions?: LanguageTier1Extensions;
  /**
   * Optional idempotent disposal hook for adapter-owned runtime resources (for example a
   * self-created Tree-sitter WASM runtime). Must never dispose externally injected runtimes.
   */
  dispose?(): Promise<void> | void;
}
