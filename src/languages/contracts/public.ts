export {
  CAPABILITY_IDS,
  CAPABILITY_STATUSES,
  TYPECHECK_SOURCES,
  getCapabilityEntry,
  hasUsableCapability,
  isCapabilityUsable,
  listCapabilitiesByStatus,
  listRequiredToolchainCapabilities,
} from "./capabilityTypes.js";
export type {
  CapabilityEntry,
  CapabilityId,
  CapabilityStatus,
  LanguageCapabilityMatrix,
  TypeCheckSource,
} from "./capabilityTypes.js";

export { PROJECT_ECOSYSTEM_KINDS } from "./projectUnitTypes.js";
export type {
  ProjectDiscoveryWarning,
  ProjectEcosystemKind,
  ProjectUnitDescriptor,
  WorkspaceDiscoveryResult,
} from "./projectUnitTypes.js";

export {
  STANDARD_ESCAPE_HATCH_CATEGORIES,
  UNIFIED_UNKNOWN_CATEGORIES,
} from "./unifiedModelTypes.js";
export type {
  DiagnosticToolchainSource,
  DiagnosticsComparabilityContext,
  ProjectConfigSliceSummary,
  StandardEscapeHatchCategory,
  UnifiedAnalyzerConfigFingerprint,
  UnifiedAnalyzerInfo,
  UnifiedDiagnostic,
  UnifiedDiagnosticCategory,
  UnifiedDiagnosticsSnapshot,
  UnifiedDiagnosticsSummary,
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiReExportSource,
  UnifiedPublicApiSnapshot,
  UnifiedPublicExportCategory,
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
  UnifiedUnknownCategory,
  UnifiedUnknownSeverity,
} from "./unifiedModelTypes.js";

export type {
  PublicExportIdentity,
  UnifiedPublicApiIdentityVersion,
} from "./publicApiIdentity.js";

export {
  API_SCOPE_CALLABLE_HINT,
  API_SCOPE_EXPLICIT_ENTRIES_HINT,
  normalizeApiScopeSelection,
} from "./apiScopeTypes.js";
export type {
  ApiCoverage,
  ApiScopeMode,
  ApiScopeRequest,
  ApiScopeSelection,
  ApiScopeSelectionInput,
  ResolvedApiScope,
} from "./apiScopeTypes.js";

export type {
  GraphView,
  ImportDetail,
  ImportForm,
  ProjectTestCommandResolution,
  ProjectTestCommandSpec,
  RawAnalyzedFileFact,
  RawDependencyEdgeKind,
  RawExternalConsumerSummary,
  RawExternalConsumersSlice,
  RawExternalImportMode,
  RawFileDependencyFact,
  RawKnownCycleRef,
  RawPackageDependencyFact,
  RawProjectAnalysisFacts,
  RawReferenceKind,
  RawSliceCycleSymbolEdge,
  RawSliceFacts,
  RawSliceInternalEdge,
  RawSliceSymbolNode,
  RawSymbolReferenceLocation,
  RawSymbolReferencesResult,
  RawSymbolSummary,
  SyntaxCheckDiagnostic,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
} from "./rawAnalysisFacts.js";

export type {
  ExtractFunctionParameterSpec,
  ExtractFunctionPlanPayload,
  ExtractFunctionReturnSpec,
  ExtractFunctionTransformPlan,
  ExtractFunctionTransformReceipt,
  PlanExtractFunctionInput,
} from "./extractTransformTypes.js";

export {
  SUPPORTED_MOVE_SYMBOL_KINDS,
  SUPPORTED_RENAME_SYMBOL_KINDS,
} from "./transformTypes.js";
export type {
  AppliedFileSummary,
  ApplyTransformPlanInput,
  ImportExtensionStyle,
  MovableSymbolKind,
  MoveClosureOptions,
  MoveSymbolPlanPayload,
  MoveSymbolTransformPlan,
  MoveSymbolTransformReceipt,
  PlanMoveSymbolInput,
  PlanRenameSymbolInput,
  PlannedFileAction,
  PlannedFileChange,
  PlannedFileRole,
  PlannedImportUpdate,
  PlannedImportUpdateKind,
  PlannedReExport,
  PlannedRenameEdit,
  PublicExportRenamePolicy,
  RefactoringError,
  RefactoringErrorCode,
  RefactoringErrorEvidence,
  RefactoringFileWriteError,
  RefactoringFileWriter,
  RefactoringSourcePosition,
  RefactoringSyntaxErrorDetail,
  RenameEditKind,
  RenameSymbolPlanPayload,
  RenameSymbolTransformPlan,
  RenameSymbolTransformReceipt,
  SupportedMoveSymbolKind,
  SupportedRenameSymbolKind,
  TransformPlan,
  TransformPlanPayload,
  TransformReceipt,
} from "./transformTypes.js";

export {
  EXTERNAL_CHECK_CATEGORIES,
  EXTERNAL_CHECK_TRUST_LEVELS,
  SEMANTIC_PRECISION_LEVELS,
} from "./externalToolTypes.js";
export type {
  DeadCodeConfidence,
  DeadCodeFinding,
  DeadCodeFindingKind,
  DeadCodeProviderPort,
  DeadCodeScanResult,
  ExternalCheckCategory,
  ExternalCheckProbeResult,
  ExternalCheckProviderPort,
  ExternalCheckTrustLevel,
  ExternalDiagnosticItem,
  ExternalDiagnosticRunResult,
  ExternalDiagnosticSeverity,
  ExternalDiagnosticSummary,
  FindSemanticReferencesInput,
  LanguageTier1Extensions,
  ProbeExternalCheckInput,
  ProbeSemanticUpgradeInput,
  RunExternalCheckInput,
  ScanDeadCodeInput,
  SemanticPrecisionLevel,
  SemanticUpgradeProbeResult,
  SemanticUpgradeProviderPort,
} from "./externalToolTypes.js";

export type {
  LanguagePortError,
  LanguagePortErrorCode,
} from "./portErrorTypes.js";

export type {
  CaptureUnifiedPublicApiInput,
  CollectTypeDiagnosticsInput,
  DependencyCapabilityEntry,
  DependencyCapabilityStatus,
  DependencyLookupSource,
  DependencyLookupSourceKind,
  ExtractSliceFactsInput,
  FindRawReferencesInput,
  LanguageAdapter,
  LanguageAnalysisFactsSession,
  ListRawSymbolsInput,
  LocalToolchainStaticInfo,
  NativeTransformProviderPort,
  OpenLanguageSessionInput,
  ProbeToolchainInput,
  ProjectDetectionBoundary,
  ProjectDetectionHints,
  ProjectDetectorPort,
  ResolveTestCommandInput,
  ResolveWorktreeDependencyInput,
  RuntimeToolchainAvailability,
  StaticAnalysisProviderPort,
  SyntaxAndPatchSupportPort,
  ToolchainProbeItem,
  VerificationProviderPort,
  WorktreeDependencyCapabilities,
  WorktreeDependencyContextSummary,
  WorktreeDependencyProviderPort,
  WorktreeDependencyStrategyMode,
} from "./languagePorts.js";
