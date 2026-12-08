import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { EvolutionEvidenceReport, FileChurnMetrics } from "./evolutionMetrics.js";
import type { ArchitectureFitnessSnapshot, FileComplexityMetrics } from "./fitnessTypes.js";
import type {
  BlockedRefactorFile,
  CycleBreakStep,
  RefactorWorkOrder,
  SafeRefactorStep,
  WorkOrderIntent,
} from "./planTypes.js";
import type { DependencyGraphReport, FileMetrics } from "./types.js";

const FN_LINES_HOTSPOT = 70;
const FN_COMPLEXITY_HOTSPOT = 15;
const LARGE_FILE_LINES = 200;

export interface BuildWorkOrdersInput {
  readonly dependencyGraph: DependencyGraphReport;
  readonly safeSteps: readonly SafeRefactorStep[];
  readonly cycleBreakSteps: readonly CycleBreakStep[];
  readonly blockedFiles: readonly BlockedRefactorFile[];
  readonly architectureFitness?: ArchitectureFitnessSnapshot;
  readonly relatedTestFilesByFile?: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly evolution?: EvolutionEvidenceReport;
}

type DraftWorkOrder = Omit<RefactorWorkOrder, "priority">;

interface EvolutionIndex {
  readonly available: boolean;
  readonly churnByFile: ReadonlyMap<WorkspacePath, FileChurnMetrics>;
  readonly maxCouplingByFile: ReadonlyMap<WorkspacePath, number>;
}

interface ScoredOrderGroup {
  readonly score: number;
  readonly originalIndex: number;
  readonly orders: readonly DraftWorkOrder[];
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function buildEvolutionIndex(evolution: EvolutionEvidenceReport | undefined): EvolutionIndex {
  if (evolution === undefined || !evolution.available) {
    return { available: false, churnByFile: new Map(), maxCouplingByFile: new Map() };
  }
  const maxCouplingByFile = new Map<WorkspacePath, number>();
  for (const pair of evolution.coChangePairs) {
    maxCouplingByFile.set(pair.fileA, Math.max(maxCouplingByFile.get(pair.fileA) ?? 0, pair.couplingRatio));
    maxCouplingByFile.set(pair.fileB, Math.max(maxCouplingByFile.get(pair.fileB) ?? 0, pair.couplingRatio));
  }
  return {
    available: true,
    churnByFile: new Map(evolution.fileChurn.map((item) => [item.file, item])),
    maxCouplingByFile,
  };
}

function scoreFileStatic(
  metrics: FileMetrics | undefined,
  cx: FileComplexityMetrics | undefined,
  relatedTestCount: number,
): number {
  const lines = cx?.effectiveLines ?? metrics?.effectiveLines ?? 0;
  const maxCc = cx?.maxCyclomaticComplexity ?? 0;
  const fanIn = metrics?.fanIn ?? 0;
  const cycleBonus = metrics?.inCycle ? 12 : 0;
  const untestedBonus = relatedTestCount === 0 ? 15 : 0;
  return lines * 0.08 + maxCc * 1.5 + fanIn * 2 + cycleBonus + untestedBonus;
}

function scoreFileEvolution(file: WorkspacePath, evo: EvolutionIndex): { readonly boost: number; readonly commits: number } {
  if (!evo.available) return { boost: 0, commits: 0 };
  const churn = evo.churnByFile.get(file);
  const commits = churn?.commitCount ?? 0;
  const recency = churn?.recencyScore ?? 0;
  const coupling = evo.maxCouplingByFile.get(file) ?? 0;
  return { boost: commits * 8 + recency * 6 + coupling * 10, commits };
}

function computeCalibratedScore(
  files: readonly WorkspacePath[],
  relatedTestCount: number,
  metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>,
  cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>,
  evo: EvolutionIndex,
): { readonly score: number; readonly maxChurnCommits: number } {
  let maxStatic = 0;
  let maxEvo = 0;
  let maxChurnCommits = 0;
  for (const file of files) {
    maxStatic = Math.max(maxStatic, scoreFileStatic(metricsByFile.get(file), cxByFile.get(file), relatedTestCount));
    const evoScore = scoreFileEvolution(file, evo);
    maxEvo = Math.max(maxEvo, evoScore.boost);
    maxChurnCommits = Math.max(maxChurnCommits, evoScore.commits);
  }
  return { score: round2(maxStatic + maxEvo), maxChurnCommits };
}

function flattenGroups(groups: readonly ScoredOrderGroup[], sortByScore: boolean): DraftWorkOrder[] {
  const ordered = sortByScore
    ? [...groups].sort((l, r) => (r.score !== l.score ? r.score - l.score : l.originalIndex - r.originalIndex))
    : groups;
  const result: DraftWorkOrder[] = [];
  for (const group of ordered) result.push(...group.orders);
  return result;
}

function isTestLikePath(filePath: WorkspacePath): boolean {
  const segs = filePath.toLowerCase().split("/");
  const base = segs[segs.length - 1] ?? "";
  return (
    segs.some((seg) => seg === "__tests__" || seg === "test" || seg === "tests") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.(py|go)$/.test(base)
  );
}

function resolveRelatedTests(
  files: readonly WorkspacePath[],
  explicitMap: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>> | undefined,
  graph: DependencyGraphReport,
): readonly WorkspacePath[] {
  const found = new Set<WorkspacePath>();
  for (const file of files) {
    if (explicitMap !== undefined) {
      for (const testFile of explicitMap[file] ?? []) found.add(testFile);
      continue;
    }
    for (const edge of graph.edges) {
      if (edge.to === file && isTestLikePath(edge.from)) found.add(edge.from);
    }
  }
  return [...found].sort(compareWorkspacePaths);
}

function isHotspot(step: SafeRefactorStep, cx: FileComplexityMetrics | undefined): boolean {
  return (
    step.action === "extract_or_split_hotspot" ||
    (cx !== undefined && (cx.maxFunctionLines >= FN_LINES_HOTSPOT || cx.maxCyclomaticComplexity >= FN_COMPLEXITY_HOTSPOT))
  );
}

function chooseIntent(step: SafeRefactorStep, cx: FileComplexityMetrics | undefined): WorkOrderIntent {
  if (cx !== undefined && cx.effectiveLines >= LARGE_FILE_LINES) return "split_module";
  if (cx !== undefined && (cx.maxFunctionLines >= FN_LINES_HOTSPOT || cx.maxCyclomaticComplexity >= FN_COMPLEXITY_HOTSPOT)) {
    return "extract_function";
  }
  return step.action === "extract_or_split_hotspot" ? "split_module" : "general_refactor";
}

function makeLockOrder(
  orderId: string,
  targetFiles: readonly WorkspacePath[],
  lines: number,
  rationale: string,
  priorityScore?: number,
): DraftWorkOrder {
  return {
    orderId,
    ...(priorityScore !== undefined ? { priorityScore } : {}),
    recommendedMode: "lock_behavior",
    recommendedIntent: "add_characterization_tests",
    targetFiles,
    relatedTestFiles: [],
    estimatedBlastRadius: {
      fileCount: Math.max(1, targetFiles.length),
      estimatedLines: Math.min(250, Math.max(40, Math.round(lines * 0.35))),
      riskLevel: "low",
    },
    prerequisites: [],
    requiresHumanApproval: false,
    blockingUnknownIds: [],
    acceptanceCriteria: [
      `Add characterization tests covering exported behavior of ${targetFiles.join(", ")} in mode='lock_behavior'.`,
      "Pass all 4 gates (typecheck, public_api, architecture_fitness, project_tests) before refactoring.",
    ],
    rationale,
  };
}

function buildCycleGroups(
  input: BuildWorkOrdersInput,
  metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>,
  cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>,
  evo: EvolutionIndex,
): readonly ScoredOrderGroup[] {
  const totalCycles = input.cycleBreakSteps.length;
  return input.cycleBreakSteps.map((step, idx) => {
    const relatedTests = resolveRelatedTests(step.files, input.relatedTestFilesByFile, input.dependencyGraph);
    const totalLines = step.files.reduce((s, f) => s + (metricsByFile.get(f)?.effectiveLines ?? 0), 0);
    const { score, maxChurnCommits } = computeCalibratedScore(step.files, relatedTests.length, metricsByFile, cxByFile, evo);
    const scoreOpt = evo.available ? { priorityScore: score } : {};
    const groupOrders: DraftWorkOrder[] = [];
    const prerequisites: string[] = [];
    if (relatedTests.length === 0) {
      const lockId = `wo-lock-cycle-${idx + 1}`;
      groupOrders.push(
        makeLockOrder(lockId, step.files, totalLines, `Cycle '${step.cycleId}' has 0 discovered related test files; lock externally observable behavior before breaking the cycle.`, evo.available ? score : undefined),
      );
      prerequisites.push(lockId);
    }
    const requiresHumanApproval = step.blockedUnknownIds.length > 0;
    if (requiresHumanApproval) prerequisites.push(`Human approval required for blocking unknown(s): ${step.blockedUnknownIds.join(", ")}`);
    const churnNote = maxChurnCommits > 0 ? ` Evolution evidence: ${maxChurnCommits} recent commit(s).` : "";
    groupOrders.push({
      orderId: `wo-cycle-${idx + 1}`,
      ...scoreOpt,
      recommendedMode: "refactor",
      recommendedIntent: "break_cycle",
      targetFiles: step.files,
      relatedTestFiles: relatedTests,
      estimatedBlastRadius: { fileCount: step.files.length + 1, estimatedLines: totalLines, riskLevel: requiresHumanApproval ? "high" : "medium" },
      prerequisites,
      requiresHumanApproval,
      blockingUnknownIds: step.blockedUnknownIds,
      acceptanceCriteria: [
        `Eliminate static dependency cycle '${step.cycleId}' (cycles: ${totalCycles} -> ${Math.max(0, totalCycles - 1)}).`,
        "0 new escape hatches and 0 Public API regressions across all verification gates.",
      ],
      rationale: `${step.rationale}${churnNote}`,
    });
    return { score, originalIndex: idx, orders: groupOrders };
  });
}

function buildSafeGroups(
  input: BuildWorkOrdersInput,
  metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>,
  cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>,
  evo: EvolutionIndex,
): readonly ScoredOrderGroup[] {
  let lockSeq = 0;
  let refSeq = 0;
  const groups: ScoredOrderGroup[] = [];
  for (const step of input.safeSteps) {
    if (isTestLikePath(step.file)) continue;
    const cx = cxByFile.get(step.file);
    const relatedTests = resolveRelatedTests([step.file], input.relatedTestFilesByFile, input.dependencyGraph);
    const { score, maxChurnCommits } = computeCalibratedScore([step.file], relatedTests.length, metricsByFile, cxByFile, evo);
    const hotspot = isHotspot(step, cx) || maxChurnCommits >= 4;
    const groupOrders: DraftWorkOrder[] = [];
    const prerequisites: string[] = [];
    if (hotspot && relatedTests.length === 0) {
      const lockId = `wo-lock-hotspot-${++lockSeq}`;
      groupOrders.push(
        makeLockOrder(lockId, [step.file], step.metrics.effectiveLines, `Hotspot '${step.file}' (${step.metrics.effectiveLines} effective lines) has 0 discovered related test files; add characterization tests first.`, evo.available ? score : undefined),
      );
      prerequisites.push(lockId);
    }
    const churnNote = maxChurnCommits > 0 ? ` Evolution evidence: ${maxChurnCommits} recent commit(s).` : "";
    groupOrders.push({
      orderId: `wo-refactor-${++refSeq}`,
      ...(evo.available ? { priorityScore: score } : {}),
      recommendedMode: "refactor",
      recommendedIntent: chooseIntent(step, cx),
      targetFiles: [step.file],
      relatedTestFiles: relatedTests,
      estimatedBlastRadius: { fileCount: hotspot ? 2 : 1, estimatedLines: step.metrics.effectiveLines, riskLevel: hotspot && (relatedTests.length === 0 || step.riskLevel === "medium") ? "medium" : step.riskLevel },
      prerequisites,
      requiresHumanApproval: false,
      blockingUnknownIds: [],
      acceptanceCriteria: [
        hotspot ? `Reduce effective lines/complexity of '${step.file}' with 0 new escape hatches.` : `Complete scoped cleanup of '${step.file}' with 0 new escape hatches.`,
        "Preserve Public API and pass all required verification gates.",
      ],
      rationale: `${step.rationale}${churnNote}`,
    });
    groups.push({ score, originalIndex: groups.length, orders: groupOrders });
  }
  return groups;
}

function buildBlockedGroups(
  input: BuildWorkOrdersInput,
  metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>,
  cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>,
  evo: EvolutionIndex,
): readonly ScoredOrderGroup[] {
  let seq = 0;
  const groups: ScoredOrderGroup[] = [];
  for (const blocked of input.blockedFiles) {
    if (blocked.inCycle) continue;
    const relatedTests = resolveRelatedTests([blocked.file], input.relatedTestFilesByFile, input.dependencyGraph);
    const { score } = computeCalibratedScore([blocked.file], relatedTests.length, metricsByFile, cxByFile, evo);
    groups.push({
      score,
      originalIndex: groups.length,
      orders: [{
        orderId: `wo-blocked-${++seq}`,
        ...(evo.available ? { priorityScore: score } : {}),
        recommendedMode: "refactor",
        recommendedIntent: "general_refactor",
        targetFiles: [blocked.file],
        relatedTestFiles: relatedTests,
        estimatedBlastRadius: { fileCount: 1, estimatedLines: metricsByFile.get(blocked.file)?.effectiveLines ?? 0, riskLevel: "high" },
        prerequisites: [`Human review & explicit approval required for blocking unknown(s): ${blocked.blockingUnknownIds.join(", ")}`],
        requiresHumanApproval: true,
        blockingUnknownIds: blocked.blockingUnknownIds,
        acceptanceCriteria: [
          "Obtain explicit human approval bound to unknownId, sourceFingerprint, and scope before applying changes.",
          "Pass all required verification gates with 0 new escape hatches.",
        ],
        rationale: blocked.reasons.join(" "),
      }],
    });
  }
  return groups;
}

export function buildRefactorWorkOrders(input: BuildWorkOrdersInput): readonly RefactorWorkOrder[] {
  const metricsByFile = new Map(input.dependencyGraph.files.map((item) => [item.path, item]));
  const cxByFile = new Map((input.architectureFitness?.fileComplexity ?? []).map((c) => [c.file, c]));
  const evo = buildEvolutionIndex(input.evolution);
  const drafts: DraftWorkOrder[] = [
    ...flattenGroups(buildCycleGroups(input, metricsByFile, cxByFile, evo), evo.available),
    ...flattenGroups(buildSafeGroups(input, metricsByFile, cxByFile, evo), evo.available),
    ...flattenGroups(buildBlockedGroups(input, metricsByFile, cxByFile, evo), evo.available),
  ];
  return drafts.map((order, idx) => ({ ...order, priority: idx + 1 }));
}
