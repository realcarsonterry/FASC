import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { DependencyCycle, SourcePosition } from "./types.js";

export type EscapeHatchKind =
  | "explicit_any"
  | "ts_ignore"
  | "ts_nocheck"
  | "ts_expect_error"
  | "eslint_disable"
  | "double_cast_unknown"
  | "empty_catch";

export const ALL_ESCAPE_HATCH_KINDS: readonly EscapeHatchKind[] = [
  "explicit_any",
  "ts_ignore",
  "ts_nocheck",
  "ts_expect_error",
  "eslint_disable",
  "double_cast_unknown",
  "empty_catch",
];

export interface EscapeHatchFinding {
  readonly kind: EscapeHatchKind;
  readonly file: WorkspacePath;
  readonly position: SourcePosition;
  readonly detail: string;
}

export interface FileComplexityMetrics {
  readonly file: WorkspacePath;
  readonly effectiveLines: number;
  readonly maxFunctionLines: number;
  readonly maxFunctionLinesName: string | null;
  readonly maxFunctionLinesLine: number | null;
  readonly maxCyclomaticComplexity: number;
  readonly maxComplexityFunctionName: string | null;
  readonly maxComplexityFunctionLine: number | null;
}

export interface ArchitectureFitnessSnapshot {
  readonly cycleCount: number;
  readonly cycles: readonly DependencyCycle[];
  readonly escapeHatches: readonly EscapeHatchFinding[];
  readonly fileComplexity: readonly FileComplexityMetrics[];
}
