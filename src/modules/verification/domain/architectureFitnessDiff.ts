import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import {
  createZeroEscapeHatchDeltas,
  VERIFICATION_ESCAPE_HATCH_KINDS,
} from "./architectureFitnessTypes.js";
import type {
  ArchitectureFitnessDiffResult,
  ArchitectureFitnessGatePolicy,
  ArchitectureFitnessViolation,
  ArchitectureFitnessViolationCode,
  VerificationArchitectureFitnessSnapshot,
  VerificationEscapeHatchFinding,
  VerificationEscapeHatchKind,
} from "./architectureFitnessTypes.js";
import { evaluateProductionComplexity } from "./complexityFitnessDiff.js";

const TEST_DIRECTORY_PATTERN = /^(?:tests|__tests__)\/|\/__tests__\//;
const TEST_FILE_SUFFIX_PATTERN = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs)$/i;
const LOCK_BEHAVIOR_FORBIDDEN_HATCHES: readonly VerificationEscapeHatchKind[] = [
  "ts_nocheck",
  "eslint_disable",
];

const VIOLATION_PRIORITY: readonly ArchitectureFitnessViolationCode[] = [
  "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
  "CYCLE_REGRESSION",
  "CYCLE_NOT_REDUCED",
  "COMPLEXITY_REGRESSION",
];

export function isVerificationTestFilePath(filePath: WorkspacePath): boolean {
  return TEST_DIRECTORY_PATTERN.test(filePath) || TEST_FILE_SUFFIX_PATTERN.test(filePath);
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
  if (policy.touchedFiles.length > 0) {
    const unique = [...new Set(policy.touchedFiles)].sort(compareWorkspacePaths);
    return {
      prodFiles: unique.filter((file) => !isVerificationTestFilePath(file)),
      testFiles: unique.filter((file) => isVerificationTestFilePath(file)),
    };
  }
  const allProd = new Set<WorkspacePath>();
  for (const item of [...baseline.fileComplexity, ...candidate.fileComplexity]) {
    if (!isVerificationTestFilePath(item.file)) {
      allProd.add(item.file);
    }
  }
  for (const item of [...baseline.escapeHatches, ...candidate.escapeHatches]) {
    if (!isVerificationTestFilePath(item.file)) {
      allProd.add(item.file);
    }
  }
  return { prodFiles: [...allProd].sort(compareWorkspacePaths), testFiles: [] };
}

function countHatchesInFiles(
  findings: readonly VerificationEscapeHatchFinding[],
  fileSet: ReadonlySet<WorkspacePath>,
  kind: VerificationEscapeHatchKind,
): { readonly total: number; readonly byFile: Map<WorkspacePath, VerificationEscapeHatchFinding[]> } {
  const byFile = new Map<WorkspacePath, VerificationEscapeHatchFinding[]>();
  let total = 0;
  for (const finding of findings) {
    if (finding.kind !== kind || !fileSet.has(finding.file)) {
      continue;
    }
    total += 1;
    const list = byFile.get(finding.file);
    if (list !== undefined) {
      list.push(finding);
    } else {
      byFile.set(finding.file, [finding]);
    }
  }
  return { total, byFile };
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
  readonly kinds: readonly VerificationEscapeHatchKind[];
  readonly scopeLabel: string;
  readonly deltas: Record<VerificationEscapeHatchKind, number>;
  readonly violations: ArchitectureFitnessViolation[];
}): void {
  if (params.files.length === 0) {
    return;
  }
  const fileSet = new Set(params.files);
  for (const kind of params.kinds) {
    const base = countHatchesInFiles(params.baseline.escapeHatches, fileSet, kind);
    const cand = countHatchesInFiles(params.candidate.escapeHatches, fileSet, kind);
    const delta = cand.total - base.total;
    params.deltas[kind] = (params.deltas[kind] ?? 0) + delta;
    if (delta > 0) {
      const loc = findPrimaryAddedHatchLocation(base.byFile, cand.byFile);
      params.violations.push({
        code: "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
        file: loc.file,
        line: loc.line,
        message: `Added +${String(delta)} '${kind}' escape hatch(es) across ${params.scopeLabel} (baseline=${String(base.total)}, candidate=${String(cand.total)}).`,
        suggestedFix: `Remove the newly introduced '${kind}' escape hatch and fix the underlying type or error-handling contract cleanly.`,
      });
    }
  }
}

function evaluateCycles(
  baseline: VerificationArchitectureFitnessSnapshot,
  candidate: VerificationArchitectureFitnessSnapshot,
  policy: ArchitectureFitnessGatePolicy,
  violations: ArchitectureFitnessViolation[],
): void {
  if (policy.forbidNewCycles && candidate.cycleCount > baseline.cycleCount) {
    const baseKeys = new Set(baseline.cycles.map((c) => c.files.join("->")));
    const newCycle = candidate.cycles.find((c) => !baseKeys.has(c.files.join("->")));
    const cycleLabel = newCycle !== undefined ? newCycle.files.join(" -> ") : "new SCC cycle";
    violations.push({
      code: "CYCLE_REGRESSION",
      file: newCycle?.files[0] ?? null,
      line: null,
      message: `Static dependency cycles increased from ${String(baseline.cycleCount)} to ${String(candidate.cycleCount)} (${cycleLabel}).`,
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
      suggestedFix: "Remove at least one back-edge in an existing dependency cycle so total static cycleCount strictly decreases.",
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

export function evaluateArchitectureFitnessDiff(
  baseline: VerificationArchitectureFitnessSnapshot,
  candidate: VerificationArchitectureFitnessSnapshot,
  policy: ArchitectureFitnessGatePolicy,
): ArchitectureFitnessDiffResult {
  const partition = resolveFilePartition(baseline, candidate, policy);
  const deltas = createZeroEscapeHatchDeltas();
  const violations: ArchitectureFitnessViolation[] = [];
  const warnings: string[] = [];

  if (policy.forbidNewEscapeHatches) {
    checkEscapeHatchesForScope({
      baseline,
      candidate,
      files: partition.prodFiles,
      kinds: VERIFICATION_ESCAPE_HATCH_KINDS,
      scopeLabel: "touched production file(s)",
      deltas,
      violations,
    });
    if (policy.mode === "lock_behavior") {
      checkEscapeHatchesForScope({
        baseline,
        candidate,
        files: partition.testFiles,
        kinds: LOCK_BEHAVIOR_FORBIDDEN_HATCHES,
        scopeLabel: "touched test file(s)",
        deltas,
        violations,
      });
    }
  }

  evaluateCycles(baseline, candidate, policy, violations);

  evaluateProductionComplexity({
    prodFiles: partition.prodFiles,
    baselineMetrics: baseline.fileComplexity,
    candidateMetrics: candidate.fileComplexity,
    policy,
    violations,
    warnings,
  });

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
  };
}
