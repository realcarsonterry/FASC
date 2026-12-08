import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { EvolutionEvidenceReport, FileChurnMetrics } from "./evolutionMetrics.js";
import type { ArchitectureFitnessSnapshot, FileComplexityMetrics } from "./fitnessTypes.js";
import type { RefactorWorkOrder } from "./planTypes.js";
import type { DependencyGraphReport, FileMetrics } from "./types.js";

export type DraftWorkOrder = Omit<RefactorWorkOrder, "priority">;

export interface EvolutionIndex {
  readonly available: boolean;
  readonly churnByFile: ReadonlyMap<WorkspacePath, FileChurnMetrics>;
  readonly maxCouplingByFile: ReadonlyMap<WorkspacePath, number>;
}

export interface ScoredOrderGroup {
  readonly score: number;
  readonly originalIndex: number;
  readonly orders: readonly DraftWorkOrder[];
}

export interface WorkOrderScoringContext {
  readonly metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>;
  readonly cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>;
  readonly evo: EvolutionIndex;
  readonly dependencyGraph: DependencyGraphReport;
  readonly relatedTestFilesByFile?: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function buildEvolutionIndex(
  evolution: EvolutionEvidenceReport | undefined,
): EvolutionIndex {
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

export function createWorkOrderScoringContext(params: {
  readonly dependencyGraph: DependencyGraphReport;
  readonly architectureFitness?: ArchitectureFitnessSnapshot;
  readonly relatedTestFilesByFile?: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly evolution?: EvolutionEvidenceReport;
}): WorkOrderScoringContext {
  return {
    metricsByFile: new Map(params.dependencyGraph.files.map((item) => [item.path, item])),
    cxByFile: new Map((params.architectureFitness?.fileComplexity ?? []).map((cx) => [cx.file, cx])),
    evo: buildEvolutionIndex(params.evolution),
    dependencyGraph: params.dependencyGraph,
    ...(params.relatedTestFilesByFile !== undefined
      ? { relatedTestFilesByFile: params.relatedTestFilesByFile }
      : {}),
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

function scoreFileEvolution(
  file: WorkspacePath,
  evo: EvolutionIndex,
): { readonly boost: number; readonly commits: number } {
  if (!evo.available) return { boost: 0, commits: 0 };
  const churn = evo.churnByFile.get(file);
  const commits = churn?.commitCount ?? 0;
  const recency = churn?.recencyScore ?? 0;
  const coupling = evo.maxCouplingByFile.get(file) ?? 0;
  return { boost: commits * 8 + recency * 6 + coupling * 10, commits };
}

export function computeCalibratedScore(
  files: readonly WorkspacePath[],
  relatedTestCount: number,
  ctx: WorkOrderScoringContext,
): { readonly score: number; readonly maxChurnCommits: number } {
  let maxStatic = 0;
  let maxEvo = 0;
  let maxChurnCommits = 0;
  for (const file of files) {
    maxStatic = Math.max(
      maxStatic,
      scoreFileStatic(ctx.metricsByFile.get(file), ctx.cxByFile.get(file), relatedTestCount),
    );
    const evoScore = scoreFileEvolution(file, ctx.evo);
    maxEvo = Math.max(maxEvo, evoScore.boost);
    maxChurnCommits = Math.max(maxChurnCommits, evoScore.commits);
  }
  return { score: round2(maxStatic + maxEvo), maxChurnCommits };
}

export function flattenScoredGroups(
  groups: readonly ScoredOrderGroup[],
  sortByScore: boolean,
): DraftWorkOrder[] {
  const ordered = sortByScore
    ? [...groups].sort((l, r) => (r.score !== l.score ? r.score - l.score : l.originalIndex - r.originalIndex))
    : groups;
  const result: DraftWorkOrder[] = [];
  for (const group of ordered) result.push(...group.orders);
  return result;
}

export function isTestLikePath(filePath: WorkspacePath): boolean {
  const segments = filePath.toLowerCase().split("/");
  const base = segments[segments.length - 1] ?? "";
  return (
    segments.some((seg) => seg === "__tests__" || seg === "test" || seg === "tests") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.(py|go)$/.test(base)
  );
}

export function resolveRelatedTests(
  files: readonly WorkspacePath[],
  ctx: WorkOrderScoringContext,
): readonly WorkspacePath[] {
  const found = new Set<WorkspacePath>();
  for (const file of files) {
    if (ctx.relatedTestFilesByFile !== undefined) {
      for (const testFile of ctx.relatedTestFilesByFile[file] ?? []) found.add(testFile);
      continue;
    }
    for (const edge of ctx.dependencyGraph.edges) {
      if (edge.to === file && isTestLikePath(edge.from)) found.add(edge.from);
    }
  }
  return [...found].sort(compareWorkspacePaths);
}

export function makeLockOrder(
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
