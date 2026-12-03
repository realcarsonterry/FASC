import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import { scanSourceFileEscapeHatches } from "./astEscapeHatchScanner.js";
import type {
  ArchitectureFitnessSnapshot,
  EscapeHatchFinding,
  FileComplexityMetrics,
} from "./domain/fitnessTypes.js";
import type { DependencyGraphReport } from "./domain/types.js";
import { extractDependencyGraph } from "./extractDependencyGraph.js";
import { measureFileComplexity } from "./measureFileComplexity.js";

function compareEscapeHatches(left: EscapeHatchFinding, right: EscapeHatchFinding): number {
  const fileCmp = compareWorkspacePaths(left.file, right.file);
  if (fileCmp !== 0) {
    return fileCmp;
  }
  if (left.position.line !== right.position.line) {
    return left.position.line - right.position.line;
  }
  if (left.position.column !== right.position.column) {
    return left.position.column - right.position.column;
  }
  return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0;
}

export function captureProjectArchitectureFitness(
  managedProject: ManagedTsProject,
  precomputedGraph?: DependencyGraphReport,
): ArchitectureFitnessSnapshot {
  const graph = precomputedGraph ?? extractDependencyGraph(managedProject);
  const workspaceFiles = managedProject.getWorkspaceSourceFiles();

  const escapeHatches: EscapeHatchFinding[] = [];
  const fileComplexity: FileComplexityMetrics[] = [];

  for (const { workspacePath, sourceFile } of workspaceFiles) {
    escapeHatches.push(...scanSourceFileEscapeHatches(workspacePath, sourceFile));
    fileComplexity.push(measureFileComplexity(workspacePath, sourceFile));
  }

  escapeHatches.sort(compareEscapeHatches);
  fileComplexity.sort((left, right) => compareWorkspacePaths(left.file, right.file));

  return {
    cycleCount: graph.cycles.length,
    cycles: graph.cycles,
    escapeHatches,
    fileComplexity,
  };
}
