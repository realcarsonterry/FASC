import type {
  StandardEscapeHatchCategory,
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
} from "../../../languages/contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { DependencyCycle } from "./types.js";

export type EscapeHatchCategory = StandardEscapeHatchCategory;

export type EscapeHatchFinding = UnifiedEscapeHatchFinding;

export type FileComplexityMetrics = UnifiedFileComplexityMetrics;

export interface FitnessDependencyEdge {
  readonly from: WorkspacePath;
  readonly to: WorkspacePath;
}

export interface ArchitectureFitnessSnapshot {
  readonly cycleCount: number;
  readonly cycles: readonly DependencyCycle[];
  readonly escapeHatches: readonly EscapeHatchFinding[];
  readonly fileComplexity: readonly FileComplexityMetrics[];
  readonly dependencyEdges?: readonly FitnessDependencyEdge[];
}
