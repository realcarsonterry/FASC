import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ArchitectureFitnessGatePolicy,
  ArchitectureFitnessViolation,
  VerificationFileComplexityMetrics,
} from "./architectureFitnessTypes.js";

const TRANSITIONAL_SPLIT_LINE_RATIO = 0.75;

interface TransitionContext {
  readonly hasShrunkOversizedFile: boolean;
  readonly maxOversizedBaselineLines: number;
  readonly touchedMaximaNonIncreasing: boolean;
  readonly baselineMaxComplexity: number;
}

function buildTransitionContext(
  prodFiles: readonly WorkspacePath[],
  baseMap: ReadonlyMap<WorkspacePath, VerificationFileComplexityMetrics>,
  candMap: ReadonlyMap<WorkspacePath, VerificationFileComplexityMetrics>,
  policy: ArchitectureFitnessGatePolicy,
): TransitionContext {
  let hasShrunkOversizedFile = false;
  let maxOversizedBaselineLines = 0;
  let baseMaxEff = 0;
  let candMaxEff = 0;
  let baseMaxFn = 0;
  let candMaxFn = 0;
  let baselineMaxComplexity = 0;

  for (const file of prodFiles) {
    const base = baseMap.get(file);
    const cand = candMap.get(file);
    if (base !== undefined) {
      baseMaxEff = Math.max(baseMaxEff, base.effectiveLines);
      baseMaxFn = Math.max(baseMaxFn, base.maxFunctionLines);
      baselineMaxComplexity = Math.max(baselineMaxComplexity, base.maxCyclomaticComplexity);
      if (base.effectiveLines > policy.maxEffectiveLines) {
        maxOversizedBaselineLines = Math.max(maxOversizedBaselineLines, base.effectiveLines);
        if (cand !== undefined && cand.effectiveLines < base.effectiveLines) {
          hasShrunkOversizedFile = true;
        }
      }
    }
    if (cand !== undefined) {
      candMaxEff = Math.max(candMaxEff, cand.effectiveLines);
      candMaxFn = Math.max(candMaxFn, cand.maxFunctionLines);
    }
  }

  return {
    hasShrunkOversizedFile,
    maxOversizedBaselineLines,
    touchedMaximaNonIncreasing: candMaxEff <= baseMaxEff && candMaxFn <= baseMaxFn,
    baselineMaxComplexity,
  };
}

function checkExistingFileComplexity(
  base: VerificationFileComplexityMetrics,
  cand: VerificationFileComplexityMetrics,
  policy: ArchitectureFitnessGatePolicy,
  violations: ArchitectureFitnessViolation[],
): void {
  if (cand.effectiveLines > policy.maxEffectiveLines && cand.effectiveLines > base.effectiveLines) {
    violations.push({
      code: "COMPLEXITY_REGRESSION",
      file: cand.file,
      line: null,
      message: `File '${cand.file}' effectiveLines worsened from ${String(base.effectiveLines)} to ${String(cand.effectiveLines)} (threshold=${String(policy.maxEffectiveLines)}).`,
      suggestedFix: `Extract a cohesive responsibility out of '${cand.file}' instead of growing an already oversized file.`,
    });
  }
  if (cand.maxFunctionLines > policy.maxFunctionLines && cand.maxFunctionLines > base.maxFunctionLines) {
    const fnName = cand.maxFunctionLinesName ?? "<anonymous>";
    violations.push({
      code: "COMPLEXITY_REGRESSION",
      file: cand.file,
      line: cand.maxFunctionLinesLine,
      message: `File '${cand.file}' maxFunctionLines worsened from ${String(base.maxFunctionLines)} to ${String(cand.maxFunctionLines)} in '${fnName}' (threshold=${String(policy.maxFunctionLines)}).`,
      suggestedFix: `Decompose function '${fnName}' into smaller cohesive helpers within ${String(policy.maxFunctionLines)} effective lines.`,
    });
  }
  if (
    cand.maxCyclomaticComplexity > policy.maxCyclomaticComplexity &&
    cand.maxCyclomaticComplexity > base.maxCyclomaticComplexity
  ) {
    const fnName = cand.maxComplexityFunctionName ?? "<anonymous>";
    violations.push({
      code: "COMPLEXITY_REGRESSION",
      file: cand.file,
      line: cand.maxComplexityFunctionLine,
      message: `File '${cand.file}' maxCyclomaticComplexity worsened from ${String(base.maxCyclomaticComplexity)} to ${String(cand.maxCyclomaticComplexity)} in '${fnName}' (threshold=${String(policy.maxCyclomaticComplexity)}).`,
      suggestedFix: `Simplify branching in '${fnName}' using guard clauses or helper functions.`,
    });
  }
}

function isEligibleForTransitionalSplit(
  cand: VerificationFileComplexityMetrics,
  exceedsCyc: boolean,
  transition: TransitionContext,
): boolean {
  return (
    transition.hasShrunkOversizedFile &&
    cand.effectiveLines < transition.maxOversizedBaselineLines * TRANSITIONAL_SPLIT_LINE_RATIO &&
    transition.touchedMaximaNonIncreasing &&
    (!exceedsCyc || cand.maxCyclomaticComplexity <= transition.baselineMaxComplexity)
  );
}

function recordNewFileComplexityViolations(
  cand: VerificationFileComplexityMetrics,
  policy: ArchitectureFitnessGatePolicy,
  flags: { readonly exceedsLines: boolean; readonly exceedsFn: boolean; readonly exceedsCyc: boolean },
  violations: ArchitectureFitnessViolation[],
): void {
  if (flags.exceedsLines) {
    violations.push({
      code: "COMPLEXITY_REGRESSION",
      file: cand.file,
      line: null,
      message: `New file '${cand.file}' has ${String(cand.effectiveLines)} effective lines, exceeding threshold ${String(policy.maxEffectiveLines)}.`,
      suggestedFix: `Split '${cand.file}' into smaller modules under ${String(policy.maxEffectiveLines)} effective lines.`,
    });
  }
  if (flags.exceedsFn) {
    const fnName = cand.maxFunctionLinesName ?? "<anonymous>";
    violations.push({
      code: "COMPLEXITY_REGRESSION",
      file: cand.file,
      line: cand.maxFunctionLinesLine,
      message: `New file '${cand.file}' function '${fnName}' has ${String(cand.maxFunctionLines)} effective lines (threshold=${String(policy.maxFunctionLines)}).`,
      suggestedFix: `Break '${fnName}' into smaller helpers under ${String(policy.maxFunctionLines)} effective lines.`,
    });
  }
  if (flags.exceedsCyc) {
    const fnName = cand.maxComplexityFunctionName ?? "<anonymous>";
    violations.push({
      code: "COMPLEXITY_REGRESSION",
      file: cand.file,
      line: cand.maxComplexityFunctionLine,
      message: `New file '${cand.file}' function '${fnName}' has cyclomatic complexity ${String(cand.maxCyclomaticComplexity)} (threshold=${String(policy.maxCyclomaticComplexity)}).`,
      suggestedFix: `Reduce branching complexity in '${fnName}' to <= ${String(policy.maxCyclomaticComplexity)}.`,
    });
  }
}

function checkNewFileComplexity(
  cand: VerificationFileComplexityMetrics,
  policy: ArchitectureFitnessGatePolicy,
  transition: TransitionContext,
  violations: ArchitectureFitnessViolation[],
  warnings: string[],
): void {
  const exceedsLines = cand.effectiveLines > policy.maxEffectiveLines;
  const exceedsFn = cand.maxFunctionLines > policy.maxFunctionLines;
  const exceedsCyc = cand.maxCyclomaticComplexity > policy.maxCyclomaticComplexity;
  if (!exceedsLines && !exceedsFn && !exceedsCyc) {
    return;
  }

  if (isEligibleForTransitionalSplit(cand, exceedsCyc, transition)) {
    warnings.push(
      `Transitional two-step split exemption granted for new file '${cand.file}' (${String(cand.effectiveLines)} effective lines < 75% of baseline max ${String(transition.maxOversizedBaselineLines)}); continue splitting below ${String(policy.maxEffectiveLines)} lines.`,
    );
    return;
  }

  recordNewFileComplexityViolations(cand, policy, { exceedsLines, exceedsFn, exceedsCyc }, violations);
}

export function evaluateProductionComplexity(params: {
  readonly prodFiles: readonly WorkspacePath[];
  readonly baselineMetrics: readonly VerificationFileComplexityMetrics[];
  readonly candidateMetrics: readonly VerificationFileComplexityMetrics[];
  readonly policy: ArchitectureFitnessGatePolicy;
  readonly violations: ArchitectureFitnessViolation[];
  readonly warnings: string[];
}): void {
  const baseMap = new Map(params.baselineMetrics.map((item) => [item.file, item]));
  const candMap = new Map(params.candidateMetrics.map((item) => [item.file, item]));
  const transition = buildTransitionContext(params.prodFiles, baseMap, candMap, params.policy);

  for (const file of params.prodFiles) {
    const cand = candMap.get(file);
    if (cand === undefined) {
      continue;
    }
    const base = baseMap.get(file);
    if (base !== undefined) {
      checkExistingFileComplexity(base, cand, params.policy, params.violations);
    } else {
      checkNewFileComplexity(cand, params.policy, transition, params.violations, params.warnings);
    }
  }
}
