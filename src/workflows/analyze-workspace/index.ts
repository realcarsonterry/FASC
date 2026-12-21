export type { WorkspaceDoctorReport } from "../../modules/workspace/public.js";
export { runAnalyzeWorkspace } from "./analyzeWorkspace.js";
export { runDiscoverWorkspace } from "./discoverWorkspace.js";
export { runDoctorWorkspace } from "./doctorWorkspace.js";
export type {
  AnalysisSessionFactoryPort,
  AnalysisSessionPort,
  AnalyzeWorkspacePorts,
  WorkspaceDoctorPort,
} from "./ports.js";
export type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspaceReport,
  DiscoverWorkspaceInput,
  DiscoverWorkspaceReport,
  DoctorWorkspaceInput,
  DoctorWorkspaceReport,
  ProjectUnitAnalysisEntry,
  WorkflowError,
  WorkflowErrorCode,
  WorkspaceAnalysisSummary,
} from "./types.js";
export type {
  DependencyPreflightSummary,
  GateExplanationItem,
  GatePlanNecessity,
  GatePlanReadiness,
  PreflightBlockerItem,
  ProjectVerificationPreflightPlan,
  StaticTestClassificationStatus,
  StaticTestClassificationSummary,
  ToolchainPreflightSummary,
  VerificationPreflightPlanReport,
} from "../shared/verificationPreflightPlan.js";
