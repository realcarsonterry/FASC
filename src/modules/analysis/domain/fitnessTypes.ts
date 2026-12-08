import type {
  StandardEscapeHatchCategory,
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
} from "../../../languages/contracts/public.js";
import type { DependencyCycle } from "./types.js";

export type EscapeHatchCategory = StandardEscapeHatchCategory;

export type EscapeHatchFinding = UnifiedEscapeHatchFinding;

export type FileComplexityMetrics = UnifiedFileComplexityMetrics;

export interface ArchitectureFitnessSnapshot {
  readonly cycleCount: number;
  readonly cycles: readonly DependencyCycle[];
  readonly escapeHatches: readonly EscapeHatchFinding[];
  readonly fileComplexity: readonly FileComplexityMetrics[];
}
