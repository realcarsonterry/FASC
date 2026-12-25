import { parseSymbolId } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ArchitectureFitnessViolation,
  StructuralGoalEvaluation,
  StructuralGoalRequest,
  VerificationArchitectureFitnessSnapshot,
  VerificationDependencyEdge,
} from "./architectureFitnessTypes.js";

const MIN_GRAPH_BEHAVIOR_LINE_RETENTION_RATIO = 0.25;
const MIN_GRAPH_BASELINE_LINES_FOR_DELETION_GUARD = 8;

function moduleBucketOf(filePath: WorkspacePath): string {
  const idx = filePath.lastIndexOf("/");
  return idx <= 0 ? "." : filePath.slice(0, idx);
}

function resolveScopedModuleBuckets(
  affectedModules: readonly WorkspacePath[] | undefined,
  baseline: VerificationArchitectureFitnessSnapshot,
  candidate: VerificationArchitectureFitnessSnapshot,
): ReadonlySet<string> | null {
  if (affectedModules === undefined || affectedModules.length === 0) return null;
  const knownBuckets = new Set<string>();
  for (const edge of [...(baseline.dependencyEdges ?? []), ...(candidate.dependencyEdges ?? [])]) {
    knownBuckets.add(moduleBucketOf(edge.from));
    knownBuckets.add(moduleBucketOf(edge.to));
  }
  for (const metric of [...baseline.fileComplexity, ...candidate.fileComplexity]) {
    knownBuckets.add(moduleBucketOf(metric.file));
  }
  return new Set(
    affectedModules.map((entry) => (knownBuckets.has(entry) ? entry : moduleBucketOf(entry))),
  );
}

function countCrossBoundaryEdges(
  edges: readonly VerificationDependencyEdge[],
  scopedModules: ReadonlySet<string> | null,
): number {
  let count = 0;
  for (const edge of edges) {
    const fromMod = moduleBucketOf(edge.from);
    const toMod = moduleBucketOf(edge.to);
    if (fromMod === toMod) continue;
    if (scopedModules !== null && !scopedModules.has(fromMod) && !scopedModules.has(toMod)) {
      continue;
    }
    count += 1;
  }
  return count;
}

export function auditReportedBaseline(
  request: StructuralGoalRequest,
  computedBaseline: number,
  warnings: string[],
): void {
  if (request.reportedBaseline !== undefined && request.reportedBaseline !== computedBaseline) {
    warnings.push(
      `Caller self-reported structural baseline (${String(request.reportedBaseline)}) was ignored in favor of measured baseline evidence (${String(computedBaseline)}).`,
    );
  }
}

export function buildIncomparableEvaluation(params: {
  readonly request: StructuralGoalRequest;
  readonly computedBaseline: number;
  readonly reason: string;
  readonly file: WorkspacePath | null;
  readonly violations: ArchitectureFitnessViolation[];
}): StructuralGoalEvaluation {
  params.violations.push({
    code: "STRUCTURAL_GOAL_UNMET",
    file: params.file,
    line: null,
    message: `Structural goal '${params.request.intent}' (${params.request.metric}) is incomparable: ${params.reason}`,
    suggestedFix:
      "Provide complete baseline and candidate symbol/graph evidence on the same measurement scope before claiming structural improvement.",
  });
  return {
    goal: {
      intent: params.request.intent,
      target: params.request.target,
      metric: params.request.metric,
      baseline: params.computedBaseline,
    },
    met: false,
    comparable: false,
    candidateValue: null,
    delta: null,
    trackedSymbols: [params.request.target],
    incomparabilityReason: params.reason,
    detail: params.reason,
  };
}

export function checkMeasurementScopeIntegrity(params: {
  readonly request: StructuralGoalRequest;
  readonly computedBaseline: number;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly targetFile: WorkspacePath | null;
  readonly violations: ArchitectureFitnessViolation[];
}): StructuralGoalEvaluation | null {
  const { request, computedBaseline, baseline, candidate, touchedFiles, targetFile, violations } = params;
  if (baseline.fileComplexity.length === 0) return null;
  if (candidate.fileComplexity.length === 0) {
    return buildIncomparableEvaluation({
      request,
      computedBaseline,
      reason: "Candidate snapshot contains no analyzed files; measurement scope is incomparable with baseline.",
      file: targetFile,
      violations,
    });
  }
  const touchedSet = new Set(touchedFiles);
  const candFiles = new Set(candidate.fileComplexity.map((entry) => entry.file));
  const missingUntouched = baseline.fileComplexity
    .map((entry) => entry.file)
    .filter((file) => !touchedSet.has(file) && !candFiles.has(file));
  if (missingUntouched.length > 0) {
    const sample = missingUntouched.slice(0, 3).join(", ");
    return buildIncomparableEvaluation({
      request,
      computedBaseline,
      reason: `Measurement scope changed: ${String(missingUntouched.length)} untouched baseline file(s) (${sample}) disappeared from candidate snapshot.`,
      file: targetFile,
      violations,
    });
  }
  return null;
}

function checkGraphBehaviorRetention(params: {
  readonly request: StructuralGoalRequest;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly computedBaseline: number;
  readonly candidateValue: number;
  readonly touchedProdFiles: readonly WorkspacePath[];
  readonly targetFile: WorkspacePath | null;
  readonly violations: ArchitectureFitnessViolation[];
}): StructuralGoalEvaluation | null {
  const { request, baseline, candidate, computedBaseline, candidateValue, touchedProdFiles, targetFile, violations } = params;
  if (baseline.fileComplexity.length === 0 || touchedProdFiles.length === 0) return null;
  const baseByFile = new Map(baseline.fileComplexity.map((f) => [f.file, f.effectiveLines]));
  const candByFile = new Map(candidate.fileComplexity.map((f) => [f.file, f.effectiveLines]));
  let baseLines = 0;
  let candLines = 0;
  for (const file of touchedProdFiles) {
    baseLines += baseByFile.get(file) ?? 0;
    candLines += candByFile.get(file) ?? 0;
  }
  if (
    baseLines >= MIN_GRAPH_BASELINE_LINES_FOR_DELETION_GUARD &&
    candLines < baseLines * MIN_GRAPH_BEHAVIOR_LINE_RETENTION_RATIO
  ) {
    const detail =
      `Combined effective lines across touched production files dropped from ${String(baseLines)} to ${String(candLines)} (<25%), indicating behavior deletion rather than structural decoupling.`;
    violations.push({
      code: "STRUCTURAL_GOAL_UNMET",
      file: targetFile,
      line: null,
      message: detail,
      suggestedFix: "Preserve existing behavior while breaking dependency cycles or reducing cross-boundary edges.",
    });
    return {
      goal: { intent: request.intent, target: request.target, metric: request.metric, baseline: computedBaseline },
      met: false,
      comparable: true,
      candidateValue,
      delta: candidateValue - computedBaseline,
      trackedSymbols: [request.target],
      detail,
    };
  }
  return null;
}

function finalizeDecreasingGraphGoal(params: {
  readonly request: StructuralGoalRequest;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly computedBaseline: number;
  readonly candidateValue: number;
  readonly touchedProdFiles: readonly WorkspacePath[];
  readonly targetFile: WorkspacePath | null;
  readonly violations: ArchitectureFitnessViolation[];
  readonly metricLabel: string;
  readonly suggestedFix: string;
}): StructuralGoalEvaluation {
  const { request, computedBaseline, candidateValue, targetFile, violations, metricLabel, suggestedFix } = params;
  const deletionFailure = checkGraphBehaviorRetention(params);
  if (deletionFailure !== null) return deletionFailure;
  const met = candidateValue < computedBaseline;
  const unchangedHint =
    candidateValue === computedBaseline
      ? " Purely renaming or relocating code without eliminating a target dependency does not satisfy this structural goal."
      : "";
  const detail = met
    ? `${metricLabel} strictly decreased from ${String(computedBaseline)} to ${String(candidateValue)}.`
    : `${metricLabel} did not strictly decrease (baseline=${String(computedBaseline)}, candidate=${String(candidateValue)}).${unchangedHint}`;
  if (!met) {
    violations.push({
      code: "STRUCTURAL_GOAL_UNMET",
      file: targetFile,
      line: null,
      message: detail,
      suggestedFix,
    });
  }
  return {
    goal: { intent: request.intent, target: request.target, metric: request.metric, baseline: computedBaseline },
    met,
    comparable: true,
    candidateValue,
    delta: candidateValue - computedBaseline,
    trackedSymbols: [request.target],
    detail,
  };
}

function evaluateCycleCountGoal(params: {
  readonly request: StructuralGoalRequest;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly touchedProdFiles: readonly WorkspacePath[];
  readonly targetFile: WorkspacePath | null;
  readonly violations: ArchitectureFitnessViolation[];
  readonly warnings: string[];
}): StructuralGoalEvaluation {
  const { request, baseline, candidate, touchedFiles, touchedProdFiles, targetFile, violations, warnings } = params;
  const computedBaseline = baseline.cycleCount;
  auditReportedBaseline(request, computedBaseline, warnings);
  const scopeError = checkMeasurementScopeIntegrity({
    request,
    computedBaseline,
    baseline,
    candidate,
    touchedFiles,
    targetFile,
    violations,
  });
  if (scopeError !== null) return scopeError;
  if (computedBaseline === 0) {
    return buildIncomparableEvaluation({
      request,
      computedBaseline: 0,
      reason: "Baseline has 0 static dependency cycles; cycle_count reduction is not applicable.",
      file: targetFile,
      violations,
    });
  }
  return finalizeDecreasingGraphGoal({
    request,
    baseline,
    candidate,
    computedBaseline,
    candidateValue: candidate.cycleCount,
    touchedProdFiles,
    targetFile,
    violations,
    metricLabel: "Static cycle_count",
    suggestedFix: "Break at least one cycle edge so total static cycleCount strictly decreases.",
  });
}

function evaluateCrossBoundaryGoal(params: {
  readonly request: StructuralGoalRequest;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly touchedProdFiles: readonly WorkspacePath[];
  readonly targetFile: WorkspacePath | null;
  readonly violations: ArchitectureFitnessViolation[];
  readonly warnings: string[];
}): StructuralGoalEvaluation {
  const { request, baseline, candidate, touchedFiles, touchedProdFiles, targetFile, violations, warnings } = params;
  if (baseline.dependencyEdges === undefined || candidate.dependencyEdges === undefined) {
    return buildIncomparableEvaluation({
      request,
      computedBaseline: 0,
      reason: "Dependency edge snapshots are unavailable for baseline or candidate.",
      file: targetFile,
      violations,
    });
  }
  const scopedModules = resolveScopedModuleBuckets(request.affectedModules, baseline, candidate);
  const computedBaseline = countCrossBoundaryEdges(baseline.dependencyEdges, scopedModules);
  auditReportedBaseline(request, computedBaseline, warnings);
  const scopeError = checkMeasurementScopeIntegrity({
    request,
    computedBaseline,
    baseline,
    candidate,
    touchedFiles,
    targetFile,
    violations,
  });
  if (scopeError !== null) return scopeError;
  if (computedBaseline === 0) {
    return buildIncomparableEvaluation({
      request,
      computedBaseline: 0,
      reason: "Baseline has 0 cross-boundary dependency edges in the frozen scope.",
      file: targetFile,
      violations,
    });
  }
  return finalizeDecreasingGraphGoal({
    request,
    baseline,
    candidate,
    computedBaseline,
    candidateValue: countCrossBoundaryEdges(candidate.dependencyEdges, scopedModules),
    touchedProdFiles,
    targetFile,
    violations,
    metricLabel: "Cross-boundary edges",
    suggestedFix: "Consolidate or invert cross-module edges so cross-boundary dependencies strictly decrease.",
  });
}

export function evaluateCycleOrBoundaryGoal(params: {
  readonly request: StructuralGoalRequest;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly touchedProdFiles: readonly WorkspacePath[];
  readonly violations: ArchitectureFitnessViolation[];
  readonly warnings: string[];
}): StructuralGoalEvaluation {
  const parsedTarget = parseSymbolId(params.request.target);
  const targetFile = parsedTarget.ok ? parsedTarget.value.file : null;
  return params.request.metric === "cycle_count"
    ? evaluateCycleCountGoal({ ...params, targetFile })
    : evaluateCrossBoundaryGoal({ ...params, targetFile });
}
