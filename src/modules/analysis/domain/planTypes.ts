import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { TypeDiagnosticsReport } from "./inspectionTypes.js";
import type { DependencyGraphReport, UnknownScanReport } from "./types.js";

export type SafeRefactorAction =
  | "stabilize_leaf_module"
  | "extract_or_split_hotspot"
  | "tidy_module";

export type RefactorRiskLevel = "low" | "medium";

export interface SafeRefactorStepMetrics {
  readonly effectiveLines: number;
  readonly fanIn: number;
  readonly fanOut: number;
  readonly hotspotScore: number;
}

export interface SafeRefactorStep {
  readonly stepId: string;
  readonly order: number;
  readonly action: SafeRefactorAction;
  readonly file: WorkspacePath;
  readonly layer: number;
  readonly riskLevel: RefactorRiskLevel;
  readonly metrics: SafeRefactorStepMetrics;
  readonly cautionUnknownIds: readonly string[];
  readonly diagnosticErrorCount: number;
  readonly rationale: string;
}

export interface CycleBreakStep {
  readonly stepId: string;
  readonly cycleId: string;
  readonly action: "break_cycle";
  readonly files: readonly WorkspacePath[];
  readonly isSelfLoop: boolean;
  readonly edgeCount: number;
  readonly runtimeEdgeCount: number;
  readonly typeOnlyEdgeCount: number;
  readonly blockedMemberFiles: readonly WorkspacePath[];
  readonly blockedUnknownIds: readonly string[];
  readonly rationale: string;
}

export interface BlockedRefactorFile {
  readonly file: WorkspacePath;
  readonly status: "blocked";
  readonly inCycle: boolean;
  readonly blockingUnknownIds: readonly string[];
  readonly reasons: readonly string[];
  readonly suggestedActions: readonly string[];
}

export interface RefactorPlanSummary {
  readonly totalFiles: number;
  readonly safeStepCount: number;
  readonly cycleBreakStepCount: number;
  readonly blockedFileCount: number;
  readonly hasBlockingUnknowns: boolean;
  readonly hasCycles: boolean;
  readonly diagnosticErrorCount: number;
}

export interface BuildRefactorPlanInput {
  readonly dependencyGraph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly diagnostics?: TypeDiagnosticsReport;
}

export interface RefactorPlanReport {
  readonly orderingStrategy: string;
  readonly summary: RefactorPlanSummary;
  readonly safeSteps: readonly SafeRefactorStep[];
  readonly cycleBreakSteps: readonly CycleBreakStep[];
  readonly blockedFiles: readonly BlockedRefactorFile[];
  readonly limitations: readonly string[];
}
