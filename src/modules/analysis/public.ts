export {
  analyzeDependencyGraph,
  openAnalysisSession,
  scanUnknowns,
} from "./analysisSession.js";
export type {
  AnalysisError,
  AnalysisErrorCode,
  AnalysisSession,
  OpenAnalysisSessionInput,
} from "./analysisSession.js";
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
