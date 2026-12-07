import type {
  ExecutionTier,
  LanguageId,
  ProjectRootPath,
  ProjectUnitId,
} from "../../shared/languageId.js";
import type { Result } from "../../shared/result.js";
import type { SymbolId, SymbolKind } from "../../shared/symbolId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { LanguageCapabilityMatrix } from "./capabilityTypes.js";
import type { ProjectUnitDescriptor } from "./projectUnitTypes.js";
import type {
  ProjectTestCommandResolution,
  RawProjectAnalysisFacts,
  RawSliceFacts,
  RawSymbolReferenceLocation,
  RawSymbolSummary,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
} from "./rawAnalysisFacts.js";
import type {
  UnifiedDiagnosticsSnapshot,
  UnifiedPublicApiSnapshot,
} from "./unifiedModelTypes.js";

export type LanguagePortErrorCode =
  | "PROJECT_DETECTION_FAILED"
  | "SESSION_OPEN_FAILED"
  | "ANALYSIS_FAILED"
  | "FILE_NOT_IN_PROJECT"
  | "SYMBOL_NOT_FOUND"
  | "INVALID_INPUT"
  | "TOOLCHAIN_UNAVAILABLE"
  | "VERIFICATION_FAILED"
  | "DEPENDENCY_RESOLUTION_FAILED"
  | "TRANSFORM_UNSUPPORTED"
  | "TRANSFORM_FAILED";

export interface LanguagePortError {
  readonly code: LanguagePortErrorCode;
  readonly languageId: LanguageId;
  readonly message: string;
  readonly detail?: string;
  readonly causeCode?: string;
}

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
  readonly entryFiles?: readonly WorkspacePath[];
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
  ): Promise<Result<readonly RawSymbolReferenceLocation[], LanguagePortError>>;
  capturePublicApi(
    input?: CaptureUnifiedPublicApiInput,
  ): Promise<Result<UnifiedPublicApiSnapshot, LanguagePortError>>;
  collectBuiltinTypeDiagnostics?(): Promise<Result<UnifiedDiagnosticsSnapshot, LanguagePortError>>;
  dispose(): Promise<void> | void;
}

export interface StaticAnalysisProviderPort {
  readonly languageId: LanguageId;
  readonly executionTier: "tier0_static";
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
}

export interface CollectTypeDiagnosticsInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ResolveTestCommandInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
}

export interface VerificationProviderPort {
  readonly languageId: LanguageId;
  readonly typecheckTier: ExecutionTier;
  readonly projectTestsTier: ExecutionTier;
  probeToolchain(input: ProbeToolchainInput): Promise<RuntimeToolchainAvailability>;
  collectTypeDiagnostics(
    input: CollectTypeDiagnosticsInput,
  ): Promise<Result<UnifiedDiagnosticsSnapshot, LanguagePortError>>;
  resolveTestCommand(input: ResolveTestCommandInput): Promise<ProjectTestCommandResolution>;
  describeLockBehaviorTestRequirement(projectUnit: ProjectUnitDescriptor): string;
}

export type WorktreeDependencyStrategyMode = "none" | "readonly-fallback" | "explicit-install";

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
  readonly limitations: readonly string[];
}

export interface WorktreeDependencyProviderPort {
  readonly languageId: LanguageId;
  readonly executionTier: ExecutionTier;
  resolveDependencyContext(
    input: ResolveWorktreeDependencyInput,
  ): Promise<Result<WorktreeDependencyContextSummary, LanguagePortError>>;
}

export interface NativeMoveSymbolPlanInput {
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly symbolId: SymbolId;
  readonly targetPath: WorkspacePath;
  readonly preserveReExport?: boolean;
  readonly expectedSourceFingerprint?: string;
}

export interface NativeRenameSymbolPlanInput {
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly symbolId: SymbolId;
  readonly newName: string;
  readonly expectedSourceFingerprint?: string;
}

export interface NativeTransformPlanSummary {
  readonly operation: "moveSymbol" | "renameSymbol";
  readonly languageId: LanguageId;
  readonly projectId: ProjectUnitId;
  readonly planFingerprint: string;
  readonly affectedFiles: readonly WorkspacePath[];
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface NativeApplyTransformPlanInput {
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly plan: NativeTransformPlanSummary;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface NativeTransformReceiptSummary {
  readonly operation: "moveSymbol" | "renameSymbol";
  readonly languageId: LanguageId;
  readonly projectId: ProjectUnitId;
  readonly planFingerprint: string;
  readonly appliedFiles: readonly WorkspacePath[];
  readonly syntaxVerified: true;
}

export interface NativeTransformProviderPort {
  readonly languageId: LanguageId;
  readonly executionTier: "tier0_static";
  planMoveSymbol(
    input: NativeMoveSymbolPlanInput,
  ): Promise<Result<NativeTransformPlanSummary, LanguagePortError>>;
  planRenameSymbol(
    input: NativeRenameSymbolPlanInput,
  ): Promise<Result<NativeTransformPlanSummary, LanguagePortError>>;
  applyTransformPlan(
    input: NativeApplyTransformPlanInput,
  ): Promise<Result<NativeTransformReceiptSummary, LanguagePortError>>;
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
}
