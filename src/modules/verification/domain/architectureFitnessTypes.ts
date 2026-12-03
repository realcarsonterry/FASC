import type { WorkspacePath } from "../../../shared/workspacePath.js";

export type VerificationEscapeHatchKind =
  | "explicit_any"
  | "ts_ignore"
  | "ts_nocheck"
  | "ts_expect_error"
  | "eslint_disable"
  | "double_cast_unknown"
  | "empty_catch";

export const VERIFICATION_ESCAPE_HATCH_KINDS: readonly VerificationEscapeHatchKind[] = [
  "explicit_any",
  "ts_ignore",
  "ts_nocheck",
  "ts_expect_error",
  "eslint_disable",
  "double_cast_unknown",
  "empty_catch",
];

export interface VerificationEscapeHatchFinding {
  readonly kind: VerificationEscapeHatchKind;
  readonly file: WorkspacePath;
  readonly position: {
    readonly line: number;
    readonly column: number;
  };
  readonly detail: string;
}

export interface VerificationFileComplexityMetrics {
  readonly file: WorkspacePath;
  readonly effectiveLines: number;
  readonly maxFunctionLines: number;
  readonly maxFunctionLinesName: string | null;
  readonly maxFunctionLinesLine: number | null;
  readonly maxCyclomaticComplexity: number;
  readonly maxComplexityFunctionName: string | null;
  readonly maxComplexityFunctionLine: number | null;
}

export interface VerificationDependencyCycle {
  readonly id: string;
  readonly files: readonly WorkspacePath[];
}

export interface VerificationArchitectureFitnessSnapshot {
  readonly cycleCount: number;
  readonly cycles: readonly VerificationDependencyCycle[];
  readonly escapeHatches: readonly VerificationEscapeHatchFinding[];
  readonly fileComplexity: readonly VerificationFileComplexityMetrics[];
}

export interface ArchitectureFitnessGatePolicy {
  readonly touchedFiles: readonly WorkspacePath[];
  readonly mode?: "refactor" | "lock_behavior";
  readonly patchIntent?: string;
  readonly forbidNewCycles: boolean;
  readonly forbidNewEscapeHatches: boolean;
  readonly requireCycleReduction: boolean;
  readonly maxEffectiveLines: number;
  readonly maxFunctionLines: number;
  readonly maxCyclomaticComplexity: number;
}

export const DEFAULT_ARCHITECTURE_FITNESS_POLICY: ArchitectureFitnessGatePolicy = {
  touchedFiles: [],
  forbidNewCycles: true,
  forbidNewEscapeHatches: true,
  requireCycleReduction: false,
  maxEffectiveLines: 350,
  maxFunctionLines: 70,
  maxCyclomaticComplexity: 15,
};

export type ArchitectureFitnessViolationCode =
  | "ANTI_CHEAT_ESCAPE_HATCH_ADDED"
  | "CYCLE_REGRESSION"
  | "CYCLE_NOT_REDUCED"
  | "COMPLEXITY_REGRESSION";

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
  readonly netEscapeHatchDeltas: Readonly<Record<VerificationEscapeHatchKind, number>>;
  readonly violations: readonly ArchitectureFitnessViolation[];
  readonly warnings: readonly string[];
}

export interface ArchitectureFitnessGateDetails {
  readonly kind: "architecture_fitness";
  readonly mode: "diff" | "baseline_missing";
  readonly baselineCycleCount: number | null;
  readonly candidateCycleCount: number | null;
  readonly cycleDelta: number | null;
  readonly netEscapeHatchDeltas: Readonly<Record<VerificationEscapeHatchKind, number>>;
  readonly violations: readonly ArchitectureFitnessViolation[];
}

export function createZeroEscapeHatchDeltas(): Record<VerificationEscapeHatchKind, number> {
  return {
    explicit_any: 0,
    ts_ignore: 0,
    ts_nocheck: 0,
    ts_expect_error: 0,
    eslint_disable: 0,
    double_cast_unknown: 0,
    empty_catch: 0,
  };
}
