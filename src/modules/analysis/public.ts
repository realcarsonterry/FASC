export {
  createAnalysisSession,
  openAnalysisSession,
} from "./analysisEngine.js";
export type {
  AnalysisError,
  AnalysisErrorCode,
  AnalysisSession,
  OpenAnalysisSessionInput,
} from "./analysisEngine.js";
export type {
  ArchitectureFitnessSnapshot,
  EscapeHatchCategory,
  EscapeHatchFinding,
  FileComplexityMetrics,
  FitnessBlockingUnknownFinding,
} from "./domain/fitnessTypes.js";
export {
  DEFAULT_SYMBOL_LIST_LIMIT,
  MAX_SYMBOL_LIST_LIMIT,
} from "./domain/inspectionTypes.js";
export type {
  CapturePublicApiInput,
  DiagnosticCategory,
  FindReferencesInput,
  ListSymbolsInput,
  PublicApiAnalyzerInfo,
  PublicApiConfigFingerprint,
  PublicApiExportEntry,
  PublicApiReExportSource,
  PublicApiSnapshot,
  PublicExportCategory,
  ReferenceKind,
  SymbolListReport,
  SymbolReferenceLocation,
  SymbolReferencesReport,
  SymbolSummary,
  TypeDiagnostic,
  TypeDiagnosticsReport,
  TypeDiagnosticsSummary,
} from "./domain/inspectionTypes.js";
export type {
  BlockedRefactorFile,
  BuildRefactorPlanInput,
  CycleBreakStep,
  RefactorPlanReport,
  RefactorPlanSummary,
  RefactorRiskLevel,
  RefactorWorkOrder,
  SafeRefactorAction,
  SafeRefactorStep,
  SafeRefactorStepMetrics,
  WorkOrderBlastRadius,
  WorkOrderIntent,
  WorkOrderMode,
  WorkOrderRiskLevel,
} from "./domain/planTypes.js";
export {
  buildRefactorPlan,
  REFACTOR_PLAN_ORDERING_STRATEGY,
} from "./domain/refactorPlan.js";
export { adviseRefactorSlice } from "./domain/refactorSliceAdvisor.js";
export {
  DEFAULT_SLICE_MAX_CONSUMERS,
  MAX_SLICE_MAX_CONSUMERS,
} from "./domain/refactorSliceTypes.js";
export type {
  CohesiveCluster,
  CycleBreakHint,
  ExternalConsumerSummary,
  ExternalConsumersSlice,
  ExternalImportMode,
  ExtractRefactorSliceInput,
  RefactorSliceAdvice,
  RefactorSliceAdvisorInput,
  RefactorSliceReport,
  SharedBottleneckKind,
  SharedStateBottleneck,
  SliceClosureCandidate,
  SliceClosureRiskSignal,
  SliceCycleContext,
  SliceCycleSymbolEdge,
  SliceEscapeHatchSummary,
  SliceInternalEdge,
  SliceSymbolEvidenceLocation,
  SliceSymbolNode,
  TsconfigSliceSummary,
} from "./domain/refactorSliceTypes.js";
export { buildRefactorWorkOrders } from "./domain/workOrderEnricher.js";
export type { BuildWorkOrdersInput } from "./domain/workOrderEnricher.js";
export { HOTSPOT_SCORE_FORMULA } from "./domain/types.js";
export type {
  DependencyCycle,
  DependencyEdge,
  DependencyEdgeKind,
  DependencyGraphReport,
  DependencyGraphSummary,
  FileMetrics,
  FileToPackageDependencyEdge,
  GraphView,
  ImportDetail,
  ImportForm,
  PackageDependencyEdge,
  ResidualUnknown,
  SelfLoopEvidence,
  SourcePosition,
  UnknownAggregateGroup,
  UnknownCategory,
  UnknownScanReport,
  UnknownScanSummary,
  UnknownSeverity,
  UnknownsProjectionOptions,
} from "./domain/types.js";
export {
  extractSelfLoopEvidence,
  projectDependencyGraphView,
} from "./domain/graphViews.js";
export type { GraphViewUnavailableError } from "./domain/graphViews.js";
export { assessArchitecture } from "./domain/architectureAssessment.js";
export {
  ARCHITECTURE_DEBT_CATEGORIES,
  ASSESSMENT_PRIORITY_FORMULA,
} from "./domain/architectureAssessmentTypes.js";
export type {
  ArchitectureAssessmentReport,
  ArchitectureAssessmentSummary,
  ArchitectureDebtCategory,
  ArchitectureDebtEvidence,
  ArchitectureDebtFinding,
  ArchitectureDebtSeverity,
  AssessArchitectureInput,
  FileProjectOwner,
  SharedContractImpactSignal,
} from "./domain/architectureAssessmentTypes.js";
export {
  computeEvolutionMetrics,
  DEFAULT_MAX_FILES_PER_EVOLUTION_COMMIT,
  DEFAULT_MIN_CO_CHANGE_COUNT,
  DEFAULT_MIN_CO_CHANGE_RATIO,
} from "./domain/evolutionMetrics.js";
export type {
  CoChangePair,
  ComputeEvolutionMetricsOptions,
  EvolutionEvidenceReport,
  EvolutionFileChange,
  EvolutionHistoryInput,
  FileChurnMetrics,
} from "./domain/evolutionMetrics.js";
export {
  computeModuleDependencyMap,
  DEFAULT_MODULE_ROLLUP_DEPTH,
} from "./domain/moduleDependencyRollup.js";
export type {
  ComputeModuleDependencyMapInput,
  ModuleDependencyCycle,
  ModuleDependencyEdge,
  ModuleDependencyMap,
  ModuleDependencyMapSummary,
  ModuleDependencyNode,
} from "./domain/moduleDependencyRollup.js";
export type {
  DeadCodeAssessmentSummary,
  ExternalEvidenceCategory,
  ExternalEvidenceFinding,
  ExternalEvidenceSeverity,
  ExternalFindingsSummary,
} from "./domain/externalEvidenceTypes.js";
export { assessFileDeletionRisks } from "./domain/deletionRiskProfile.js";
export type {
  AssessFileDeletionRisksInput,
  FileDeletionRiskCode,
  FileDeletionRiskItem,
  FileDeletionRiskProfile,
  FileEntryRole,
} from "./domain/deletionRiskProfile.js";
export {
  ANALYSIS_LIMITATIONS,
  projectUnknownScanReport,
  summarizeUnknownsByCategoryAndDirectory,
} from "./domain/unknowns.js";
