import type { StandardEscapeHatchCategory } from "../../../languages/contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ArchitectureFitnessDiffResult,
  ArchitectureFitnessGatePolicy,
  ArchitectureFitnessViolation,
  ArchitectureFitnessViolationCode,
  VerificationArchitectureFitnessSnapshot,
  VerificationDependencyCycle,
  VerificationEscapeHatchFinding,
} from "./architectureFitnessTypes.js";
import { evaluateBlockingUnknownAdditions } from "./blockingUnknownFitnessDiff.js";
import { evaluateProductionComplexity } from "./complexityFitnessDiff.js";
import { evaluateStructuralGoal } from "./structuralGoalEvaluator.js";

const LOCK_BEHAVIOR_FORBIDDEN_CATEGORIES: ReadonlySet<StandardEscapeHatchCategory> = new Set([
  "checker_suppression",
  "linter_suppression",
]);

const VIOLATION_PRIORITY: readonly ArchitectureFitnessViolationCode[] = [
  "BLOCKING_UNKNOWN_ADDED",
  "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
  "CYCLE_REGRESSION",
  "CYCLE_NOT_REDUCED",
  "STRUCTURAL_GOAL_UNMET",
  "COMPLEXITY_REGRESSION",
];

function formatEscapeHatchKey(finding: VerificationEscapeHatchFinding): string {
  return `${finding.category}:${finding.rawKind}`;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface FilePartition {
  readonly prodFiles: readonly WorkspacePath[];
  readonly testFiles: readonly WorkspacePath[];
}

function resolveFilePartition(
  baseline: VerificationArchitectureFitnessSnapshot,
  candidate: VerificationArchitectureFitnessSnapshot,
  policy: ArchitectureFitnessGatePolicy,
): FilePartition {
  const isTestFile = policy.isTestFilePath ?? (() => false);
  if (policy.touchedFiles.length > 0) {
    const unique = [...new Set(policy.touchedFiles)].sort(compareWorkspacePaths);
    return {
      prodFiles: unique.filter((file) => !isTestFile(file)),
      testFiles: unique.filter((file) => isTestFile(file)),
    };
  }
  const allProd = new Set<WorkspacePath>();
  for (const item of [...baseline.fileComplexity, ...candidate.fileComplexity]) {
    if (!isTestFile(item.file)) {
      allProd.add(item.file);
    }
  }
  for (const item of [...baseline.escapeHatches, ...candidate.escapeHatches]) {
    if (!isTestFile(item.file)) {
      allProd.add(item.file);
    }
  }
  for (const item of [...(baseline.blockingUnknowns ?? []), ...(candidate.blockingUnknowns ?? [])]) {
    if (!isTestFile(item.file)) {
      allProd.add(item.file);
    }
  }
  return { prodFiles: [...allProd].sort(compareWorkspacePaths), testFiles: [] };
}

interface HatchCountBucket {
  readonly total: number;
  readonly byFile: Map<WorkspacePath, VerificationEscapeHatchFinding[]>;
}

function groupHatchesByKey(
  findings: readonly VerificationEscapeHatchFinding[],
  fileSet: ReadonlySet<WorkspacePath>,
  allowedCategories?: ReadonlySet<StandardEscapeHatchCategory>,
): Map<string, HatchCountBucket> {
  const grouped = new Map<string, { total: number; byFile: Map<WorkspacePath, VerificationEscapeHatchFinding[]> }>();
  for (const finding of findings) {
    if (!fileSet.has(finding.file)) {
      continue;
    }
    if (allowedCategories !== undefined && !allowedCategories.has(finding.category)) {
      continue;
    }
    const key = formatEscapeHatchKey(finding);
    let bucket = grouped.get(key);
    if (bucket === undefined) {
      bucket = { total: 0, byFile: new Map() };
      grouped.set(key, bucket);
    }
    bucket.total += 1;
    const list = bucket.byFile.get(finding.file);
    if (list !== undefined) {
      list.push(finding);
    } else {
      bucket.byFile.set(finding.file, [finding]);
    }
  }
  return grouped;
}

function findPrimaryAddedHatchLocation(
  baseByFile: ReadonlyMap<WorkspacePath, VerificationEscapeHatchFinding[]>,
  candByFile: ReadonlyMap<WorkspacePath, VerificationEscapeHatchFinding[]>,
): { readonly file: WorkspacePath | null; readonly line: number | null } {
  const sortedFiles = [...candByFile.keys()].sort(compareWorkspacePaths);
  for (const file of sortedFiles) {
    const candList = candByFile.get(file) ?? [];
    const baseCount = baseByFile.get(file)?.length ?? 0;
    if (candList.length > baseCount && candList[0] !== undefined) {
      return { file, line: candList[0].position.line };
    }
  }
  const firstFile = sortedFiles[0];
  const firstFinding = firstFile !== undefined ? candByFile.get(firstFile)?.[0] : undefined;
  return { file: firstFile ?? null, line: firstFinding?.position.line ?? null };
}

function checkEscapeHatchesForScope(params: {
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly files: readonly WorkspacePath[];
  readonly allowedCategories?: ReadonlySet<StandardEscapeHatchCategory>;
  readonly scopeLabel: string;
  readonly deltas: Record<string, number>;
  readonly violations: ArchitectureFitnessViolation[];
}): void {
  if (params.files.length === 0) {
    return;
  }
  const fileSet = new Set(params.files);
  const baseGrouped = groupHatchesByKey(
    params.baseline.escapeHatches,
    fileSet,
    params.allowedCategories,
  );
  const candGrouped = groupHatchesByKey(
    params.candidate.escapeHatches,
    fileSet,
    params.allowedCategories,
  );
  const allKeys = [...new Set([...baseGrouped.keys(), ...candGrouped.keys()])].sort(compareStrings);

  for (const key of allKeys) {
    const base = baseGrouped.get(key) ?? { total: 0, byFile: new Map() };
    const cand = candGrouped.get(key) ?? { total: 0, byFile: new Map() };
    const delta = cand.total - base.total;
    params.deltas[key] = (params.deltas[key] ?? 0) + delta;
    if (delta > 0) {
      const loc = findPrimaryAddedHatchLocation(base.byFile, cand.byFile);
      params.violations.push({
        code: "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
        file: loc.file,
        line: loc.line,
        message: `Added +${String(delta)} '${key}' escape hatch(es) across ${params.scopeLabel} (baseline=${String(base.total)}, candidate=${String(cand.total)}).`,
        suggestedFix: `Remove the newly introduced '${key}' escape hatch and fix the underlying type, lint, or error-handling contract cleanly.`,
      });
    }
  }
}

function componentKeys(cycle: VerificationDependencyCycle): string[] {
  return cycle.packages !== undefined
    ? cycle.packages.map(pkg => "package:" + pkg)
    : cycle.files.map(file => "file:" + file);
}

// Strongly connected components are disjoint. Every candidate component must
// be a subset of one baseline component, even if the total count decreases.
function findExpandedComponent(
  baseline: VerificationArchitectureFitnessSnapshot,
  candidate: VerificationArchitectureFitnessSnapshot,
): VerificationDependencyCycle | undefined {
  const owner = new Map<string, number>();
  baseline.cycles.forEach((cycle, index) => {
    for (const key of componentKeys(cycle)) owner.set(key, index);
  });
  return candidate.cycles.find(cycle => {
    const keys = componentKeys(cycle);
    const first = keys[0];
    if (first === undefined) return true;
    const original = owner.get(first);
    return original === undefined || keys.some(key => owner.get(key) !== original);
  });
}

function evaluateCycles(
  baseline: VerificationArchitectureFitnessSnapshot,
  candidate: VerificationArchitectureFitnessSnapshot,
  policy: ArchitectureFitnessGatePolicy,
  violations: ArchitectureFitnessViolation[],
): void {
  const expanded = policy.forbidNewCycles ? findExpandedComponent(baseline, candidate) : undefined;
  if (policy.forbidNewCycles && (expanded || candidate.cycleCount > baseline.cycleCount)) {
    const newCycle = expanded ?? candidate.cycles[0];
    const cycleLabel = newCycle ? (newCycle.packages ?? newCycle.files).join(", ") : "new SCC cycle";
    violations.push({
      code: "CYCLE_REGRESSION",
      file: newCycle?.files[0] ?? null,
      line: null,
      message: `New or expanded dependency cycle, or increased count (${baseline.cycleCount} -> ${candidate.cycleCount}). Members: ${cycleLabel}.`,
      suggestedFix: `Break the newly introduced cycle (${cycleLabel}) by extracting shared types/helpers into an acyclic leaf module or inverting the dependency.`,
    });
    return;
  }
  if (policy.requireCycleReduction && candidate.cycleCount >= baseline.cycleCount) {
    violations.push({
      code: "CYCLE_NOT_REDUCED",
      file: candidate.cycles[0]?.files[0] ?? null,
      line: null,
      message: `Intent 'break_cycle' requires cycleCount to strictly decrease (baseline=${String(baseline.cycleCount)}, candidate=${String(candidate.cycleCount)}).`,
      suggestedFix:
        "Remove at least one back-edge in an existing dependency cycle so total static cycleCount strictly decreases.",
    });
  }
}

function selectPrimaryReasonCode(
  violations: readonly ArchitectureFitnessViolation[],
): ArchitectureFitnessViolationCode | "PASSED" {
  for (const code of VIOLATION_PRIORITY) {
    if (violations.some((v) => v.code === code)) {
      return code;
    }
  }
  return "PASSED";
}

function evaluateAllEscapeHatches(params: {
  readonly baseline: VerificationArchitectureFitnessSnapshot;
  readonly candidate: VerificationArchitectureFitnessSnapshot;
  readonly partition: FilePartition;
  readonly policy: ArchitectureFitnessGatePolicy;
  readonly deltas: Record<string, number>;
  readonly violations: ArchitectureFitnessViolation[];
}): void {
  if (!params.policy.forbidNewEscapeHatches) {
    return;
  }
  checkEscapeHatchesForScope({
    baseline: params.baseline,
    candidate: params.candidate,
    files: params.partition.prodFiles,
    scopeLabel: "touched production file(s)",
    deltas: params.deltas,
    violations: params.violations,
  });
  if (params.policy.mode === "lock_behavior") {
    checkEscapeHatchesForScope({
      baseline: params.baseline,
      candidate: params.candidate,
      files: params.partition.testFiles,
      allowedCategories: LOCK_BEHAVIOR_FORBIDDEN_CATEGORIES,
      scopeLabel: "touched test file(s)",
      deltas: params.deltas,
      violations: params.violations,
    });
  }
}

export function evaluateArchitectureFitnessDiff(
  baseline: VerificationArchitectureFitnessSnapshot,
  candidate: VerificationArchitectureFitnessSnapshot,
  policy: ArchitectureFitnessGatePolicy,
): ArchitectureFitnessDiffResult {
  const partition = resolveFilePartition(baseline, candidate, policy);
  const deltas: Record<string, number> = {};
  const violations: ArchitectureFitnessViolation[] = [];
  const warnings: string[] = [];

  if (policy.forbidNewBlockingUnknowns !== false) {
    evaluateBlockingUnknownAdditions({
      baseline,
      candidate,
      files: partition.prodFiles,
      scopeLabel: "touched production file(s)",
      violations,
    });
  }

  evaluateAllEscapeHatches({ baseline, candidate, partition, policy, deltas, violations });

  evaluateCycles(baseline, candidate, policy, violations);

  evaluateProductionComplexity({
    prodFiles: partition.prodFiles,
    baselineMetrics: baseline.fileComplexity,
    candidateMetrics: candidate.fileComplexity,
    policy,
    violations,
    warnings,
  });

  const structuralGoalEvaluation =
    policy.structuralGoal !== undefined
      ? evaluateStructuralGoal({
          request: policy.structuralGoal,
          baseline,
          candidate,
          touchedFiles: policy.touchedFiles,
          touchedProdFiles: partition.prodFiles,
          violations,
          warnings,
        })
      : undefined;

  const primaryReasonCode = selectPrimaryReasonCode(violations);
  return {
    passed: violations.length === 0,
    primaryReasonCode,
    baselineCycleCount: baseline.cycleCount,
    candidateCycleCount: candidate.cycleCount,
    cycleDelta: candidate.cycleCount - baseline.cycleCount,
    netEscapeHatchDeltas: deltas,
    violations,
    warnings,
    ...(structuralGoalEvaluation !== undefined ? { structuralGoalEvaluation } : {}),
  };
}
