import type {
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
  UnifiedSourcePosition,
  UnifiedUnknownCategory,
} from "../../../languages/contracts/public.js";
import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export type VerificationEscapeHatchFinding = UnifiedEscapeHatchFinding;
export type VerificationFileComplexityMetrics = UnifiedFileComplexityMetrics;

export interface VerificationBlockingUnknownFinding {
  readonly id: string;
  readonly category: UnifiedUnknownCategory;
  readonly rawCategory: string;
  readonly file: WorkspacePath;
  readonly position: UnifiedSourcePosition;
  readonly reason: string;
}

export interface VerificationDependencyCycle {
  readonly packages?: readonly string[];
  readonly id: string;
  readonly files: readonly WorkspacePath[];
}

export interface VerificationDependencyEdge {
  readonly from: WorkspacePath;
  readonly to: WorkspacePath;
}

export interface VerificationSymbolComplexityMetric {
  readonly symbolId: SymbolId;
  readonly file: WorkspacePath;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly effectiveLines: number;
  readonly maxComplexity: number;
}

export type StructuralGoalIntent = "extract_function" | "split_module" | "decouple_class";
export type StructuralGoalMetric = "max_complexity" | "cycle_count" | "cross_boundary_edges";

export interface StructuralGoal {
  readonly intent: StructuralGoalIntent;
  readonly target: SymbolId;
  readonly metric: StructuralGoalMetric;
  readonly baseline: number;
}

export interface StructuralGoalRequest {
  readonly intent: StructuralGoalIntent;
  readonly target: SymbolId;
  readonly metric: StructuralGoalMetric;
  readonly extractedSymbols?: readonly SymbolId[];
  readonly affectedModules?: readonly WorkspacePath[];
  readonly reportedBaseline?: number;
}

export interface StructuralGoalEvaluation {
  readonly goal: StructuralGoal;
  readonly met: boolean;
  readonly comparable: boolean;
  readonly candidateValue: number | null;
  readonly delta: number | null;
  readonly trackedSymbols: readonly SymbolId[];
  readonly incomparabilityReason?: string;
  readonly detail: string;
}

export interface VerificationArchitectureFitnessSnapshot {
  readonly cycleCount: number;
  readonly cycles: readonly VerificationDependencyCycle[];
  readonly escapeHatches: readonly VerificationEscapeHatchFinding[];
  readonly fileComplexity: readonly VerificationFileComplexityMetrics[];
  readonly dependencyEdges?: readonly VerificationDependencyEdge[];
  readonly symbolMetrics?: readonly VerificationSymbolComplexityMetric[];
  readonly blockingUnknowns?: readonly VerificationBlockingUnknownFinding[];
}

export interface ArchitectureFitnessGatePolicy {
  readonly touchedFiles: readonly WorkspacePath[];
  readonly mode?: "refactor" | "lock_behavior";
  readonly patchIntent?: string;
  readonly isTestFilePath?: (filePath: WorkspacePath) => boolean;
  readonly forbidNewCycles: boolean;
  readonly forbidNewEscapeHatches: boolean;
  readonly forbidNewBlockingUnknowns?: boolean;
  readonly requireCycleReduction: boolean;
  readonly structuralGoal?: StructuralGoalRequest;
  readonly maxEffectiveLines: number;
  readonly maxFunctionLines: number;
  readonly maxCyclomaticComplexity: number;
}

export const DEFAULT_ARCHITECTURE_FITNESS_POLICY: ArchitectureFitnessGatePolicy = {
  touchedFiles: [],
  forbidNewCycles: true,
  forbidNewEscapeHatches: true,
  forbidNewBlockingUnknowns: true,
  requireCycleReduction: false,
  maxEffectiveLines: 350,
  maxFunctionLines: 70,
  maxCyclomaticComplexity: 15,
};

export type ArchitectureFitnessViolationCode =
  | "BLOCKING_UNKNOWN_ADDED"
  | "ANTI_CHEAT_ESCAPE_HATCH_ADDED"
  | "CYCLE_REGRESSION"
  | "CYCLE_NOT_REDUCED"
  | "COMPLEXITY_REGRESSION"
  | "STRUCTURAL_GOAL_UNMET";

export interface ArchitectureFitnessViolation {
  readonly code: ArchitectureFitnessViolationCode;
  readonly file: WorkspacePath | null;
  readonly line: number | null;
  readonly message: string;
  readonly suggestedFix: string;
}

export interface ArchitectureFitnessDiffResult {
  readonly passed: boolean;
  readonly primaryReasonCode: ArchitectureFitnessViolationCode | "PASSED";
  readonly baselineCycleCount: number;
  readonly candidateCycleCount: number;
  readonly cycleDelta: number;
  readonly netEscapeHatchDeltas: Readonly<Record<string, number>>;
  readonly violations: readonly ArchitectureFitnessViolation[];
  readonly warnings: readonly string[];
  readonly structuralGoalEvaluation?: StructuralGoalEvaluation;
}

export interface ArchitectureFitnessGateDetails {
  readonly kind: "architecture_fitness";
  readonly mode: "diff" | "baseline_missing";
  readonly baselineCycleCount: number | null;
  readonly candidateCycleCount: number | null;
  readonly cycleDelta: number | null;
  readonly netEscapeHatchDeltas: Readonly<Record<string, number>>;
  readonly violations: readonly ArchitectureFitnessViolation[];
  readonly structuralGoalEvaluation?: StructuralGoalEvaluation;
}
