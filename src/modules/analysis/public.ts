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
  SliceCycleContext,
  SliceCycleSymbolEdge,
  SliceEscapeHatchSummary,
  SliceInternalEdge,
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
  ResidualUnknown,
  SourcePosition,
  UnknownCategory,
  UnknownScanReport,
  UnknownScanSummary,
  UnknownSeverity,
} from "./domain/types.js";
export { ANALYSIS_LIMITATIONS } from "./domain/unknowns.js";
