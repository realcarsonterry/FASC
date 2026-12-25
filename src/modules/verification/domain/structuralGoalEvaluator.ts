import { parseSymbolId } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ArchitectureFitnessViolation,
  StructuralGoalEvaluation,
  StructuralGoalRequest,
  VerificationArchitectureFitnessSnapshot,
  VerificationSymbolComplexityMetric,
} from "./architectureFitnessTypes.js";
import {
  auditReportedBaseline,
  buildIncomparableEvaluation,
  checkMeasurementScopeIntegrity,
  evaluateCycleOrBoundaryGoal,
} from "./structuralGraphGoalEvaluator.js";

const MIN_BEHAVIOR_LINE_RETENTION_RATIO = 0.25;
const MIN_BASELINE_LINES_FOR_DELETION_GUARD = 8;

function collectCandidateTrackedSymbols(params: {
  readonly request: StructuralGoalRequest;
  readonly baselineTarget: VerificationSymbolComplexityMetric;
  readonly baselineSymbols: readonly VerificationSymbolComplexityMetric[];
  readonly candidateSymbols: readonly VerificationSymbolComplexityMetric[];
  readonly touchedProdFiles: ReadonlySet<WorkspacePath>;
}): {
  readonly candidateTarget: VerificationSymbolComplexityMetric | null;
  readonly tracked: readonly VerificationSymbolComplexityMetric[];
} {
  const baselineComplexityById = new Map(
    params.baselineSymbols.map((s) => [s.symbolId, s.maxComplexity]),
  );
  const explicitExtracted = new Set(params.request.extractedSymbols ?? []);

  const exactTarget = params.candidateSymbols.find((s) => s.symbolId === params.request.target) ?? null;
  const relocatedTarget =
    exactTarget ??
    params.candidateSymbols.find(
      (s) =>
        s.name === params.baselineTarget.name &&
        s.kind === params.baselineTarget.kind &&
        (params.touchedProdFiles.size === 0 || params.touchedProdFiles.has(s.file)),
    ) ??
    null;

  const trackedById = new Map<SymbolId, VerificationSymbolComplexityMetric>();
  if (relocatedTarget !== null) {
    trackedById.set(relocatedTarget.symbolId, relocatedTarget);
  }
  for (const sym of params.candidateSymbols) {
    if (explicitExtracted.has(sym.symbolId)) {
      trackedById.set(sym.symbolId, sym);
      continue;
    }
    const baseCyc = baselineComplexityById.get(sym.symbolId);
    const inTouched = params.touchedProdFiles.size === 0 || params.touchedProdFiles.has(sym.file);
    const isNewInTouched = baseCyc === undefined && inTouched;
    const isInflatedExistingInTouched =
      baseCyc !== undefined && inTouched && sym.maxComplexity > baseCyc;
    if (isNewInTouched || isInflatedExistingInTouched) {
      trackedById.set(sym.symbolId, sym);
    }
  }
  return { candidateTarget: relocatedTarget, tracked: [...trackedById.values()] };
}

function checkTrackedComplexityResult(params: {
  readonly request: StructuralGoalRequest;
  readonly baseTarget: VerificationSymbolComplexityMetric;
  readonly candidateTarget: VerificationSymbolComplexityMetric | null;
  readonly tracked: readonly VerificationSymbolComplexityMetric[];
  readonly violations: ArchitectureFitnessViolation[];
}): StructuralGoalEvaluation {
  const { request, baseTarget, candidateTarget, tracked, violations } = params;
  const computedBaseline = baseTarget.maxComplexity;
  const goal = { intent: request.intent, target: request.target, metric: request.metric, baseline: computedBaseline };

  if (tracked.length === 0) {
    const detail =
      `Target symbol '${baseTarget.name}' disappeared without extracted replacement symbols; deleting behavior does not count as complexity reduction.`;
    violations.push({
      code: "STRUCTURAL_GOAL_UNMET",
      file: baseTarget.file,
      line: null,
      message: detail,
      suggestedFix: "Preserve target behavior by extracting cohesive helper functions rather than deleting the target.",
    });
    return { goal, met: false, comparable: true, candidateValue: null, delta: null, trackedSymbols: [], detail };
  }

  const candidateMax = Math.max(...tracked.map((s) => s.maxComplexity));
  const delta = candidateMax - computedBaseline;
  const trackedSymbols = tracked.map((s) => s.symbolId);
  const combinedLines = tracked.reduce((sum, s) => sum + s.effectiveLines, 0);
  if (
    baseTarget.effectiveLines >= MIN_BASELINE_LINES_FOR_DELETION_GUARD &&
    combinedLines < baseTarget.effectiveLines * MIN_BEHAVIOR_LINE_RETENTION_RATIO
  ) {
    const detail =
      `Combined effective lines across target and extracted symbols dropped from ${String(baseTarget.effectiveLines)} to ${String(combinedLines)} (<25%), indicating behavior deletion rather than structural decomposition.`;
    violations.push({
      code: "STRUCTURAL_GOAL_UNMET",
      file: candidateTarget?.file ?? baseTarget.file,
      line: null,
      message: detail,
      suggestedFix: "Retain full business behavior while splitting branches into smaller cohesive functions.",
    });
    return { goal, met: false, comparable: true, candidateValue: candidateMax, delta, trackedSymbols, detail };
  }

  const relocatedOnly =
    candidateTarget !== null && candidateTarget.file !== baseTarget.file && tracked.length === 1;
  if (candidateMax >= computedBaseline) {
    const relocationNote = relocatedOnly
      ? " Purely relocating a symbol to another file without reducing branching complexity does not satisfy max_complexity."
      : "";
    const detail = `Tracked max_complexity did not strictly decrease for '${baseTarget.name}' (baseline=${String(computedBaseline)}, candidate=${String(candidateMax)}).${relocationNote}`;
    violations.push({
      code: "STRUCTURAL_GOAL_UNMET",
      file: candidateTarget?.file ?? baseTarget.file,
      line: null,
      message: detail,
      suggestedFix: "Decompose high-branching logic into cohesive helpers so max cyclomatic complexity strictly decreases across both the target and extracted functions.",
    });
    return { goal, met: false, comparable: true, candidateValue: candidateMax, delta, trackedSymbols, detail };
  }

  return {
    goal,
    met: true,
    comparable: true,
    candidateValue: candidateMax,
    delta,
    trackedSymbols,
    detail: `Tracked max_complexity strictly decreased from ${String(computedBaseline)} to ${String(candidateMax)} across ${String(tracked.length)} tracked symbol(s).`,
  };
}

function evaluateMaxComplexityGoal(params: {
  readonly request: StructuralGoalRequest;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly touchedProdFiles: ReadonlySet<WorkspacePath>;
  readonly violations: ArchitectureFitnessViolation[];
  readonly warnings: string[];
}): StructuralGoalEvaluation {
  const { request, baseline, candidate, touchedFiles, touchedProdFiles, violations, warnings } = params;
  const parsedTarget = parseSymbolId(request.target);
  const targetFile = parsedTarget.ok ? parsedTarget.value.file : null;
  const baseSymbols = baseline.symbolMetrics;
  const candSymbols = candidate.symbolMetrics;

  if (baseSymbols === undefined || candSymbols === undefined) {
    return buildIncomparableEvaluation({
      request,
      computedBaseline: 0,
      reason: "Symbol-level complexity snapshots are unavailable for baseline or candidate.",
      file: targetFile,
      violations,
    });
  }

  const baseTarget = baseSymbols.find((s) => s.symbolId === request.target);
  if (baseTarget === undefined) {
    return buildIncomparableEvaluation({
      request,
      computedBaseline: 0,
      reason: `Target symbol '${request.target}' was not found in baseline complexity evidence.`,
      file: targetFile,
      violations,
    });
  }

  auditReportedBaseline(request, baseTarget.maxComplexity, warnings);
  const scopeError = checkMeasurementScopeIntegrity({
    request,
    computedBaseline: baseTarget.maxComplexity,
    baseline,
    candidate,
    touchedFiles,
    targetFile,
    violations,
  });
  if (scopeError !== null) return scopeError;

  const { candidateTarget, tracked } = collectCandidateTrackedSymbols({
    request,
    baselineTarget: baseTarget,
    baselineSymbols: baseSymbols,
    candidateSymbols: candSymbols,
    touchedProdFiles,
  });

  return checkTrackedComplexityResult({
    request,
    baseTarget,
    candidateTarget,
    tracked,
    violations,
  });
}

export function evaluateStructuralGoal(params: {
  readonly request: StructuralGoalRequest;
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly touchedFiles: readonly WorkspacePath[];
  readonly touchedProdFiles: readonly WorkspacePath[];
  readonly violations: ArchitectureFitnessViolation[];
  readonly warnings: string[];
}): StructuralGoalEvaluation {
  if (params.request.metric === "max_complexity") {
    return evaluateMaxComplexityGoal({
      ...params,
      touchedProdFiles: new Set(params.touchedProdFiles),
    });
  }
  return evaluateCycleOrBoundaryGoal(params);
}
