import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { EvolutionEvidenceReport } from "./evolutionMetrics.js";
import type { ExternalEvidenceFinding } from "./externalEvidenceTypes.js";
import { buildExternalWorkOrderGroups } from "./externalWorkOrderBuilder.js";
import type { ArchitectureFitnessSnapshot, FileComplexityMetrics } from "./fitnessTypes.js";
import type { BlockedRefactorFile, CycleBreakStep, RefactorWorkOrder, SafeRefactorStep, WorkOrderIntent } from "./planTypes.js";
import type { DependencyGraphReport } from "./types.js";
import {
  computeCalibratedScore,
  createWorkOrderScoringContext,
  flattenScoredGroups,
  isTestLikePath,
  makeLockOrder,
  resolveRelatedTests,
} from "./workOrderScoring.js";
import type { DraftWorkOrder, ScoredOrderGroup, WorkOrderScoringContext } from "./workOrderScoring.js";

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
  readonly externalFindings?: readonly ExternalEvidenceFinding[];
  readonly extraGroups?: readonly ScoredOrderGroup[];
}

function isHotspot(step: SafeRefactorStep, cx: FileComplexityMetrics | undefined): boolean {
  return (
    step.action === "extract_or_split_hotspot" ||
    (cx !== undefined &&
      (cx.maxFunctionLines >= FN_LINES_HOTSPOT || cx.maxCyclomaticComplexity >= FN_COMPLEXITY_HOTSPOT))
  );
}

function chooseIntent(step: SafeRefactorStep, cx: FileComplexityMetrics | undefined): WorkOrderIntent {
  if (cx !== undefined && cx.effectiveLines >= LARGE_FILE_LINES) return "split_module";
  if (cx !== undefined && (cx.maxFunctionLines >= FN_LINES_HOTSPOT || cx.maxCyclomaticComplexity >= FN_COMPLEXITY_HOTSPOT)) {
    return "extract_function";
  }
  return step.action === "extract_or_split_hotspot" ? "split_module" : "general_refactor";
}

function buildCycleGroups(
  steps: readonly CycleBreakStep[],
  ctx: WorkOrderScoringContext,
): readonly ScoredOrderGroup[] {
  const totalCycles = steps.length;
  return steps.map((step, idx) => {
    const relatedTests = resolveRelatedTests(step.files, ctx);
    const totalLines = step.files.reduce((sum, file) => sum + (ctx.metricsByFile.get(file)?.effectiveLines ?? 0), 0);
    const { score, maxChurnCommits } = computeCalibratedScore(step.files, relatedTests.length, ctx);
    const groupOrders: DraftWorkOrder[] = [];
    const prerequisites: string[] = [];
    if (relatedTests.length === 0) {
      const lockId = `wo-lock-cycle-${idx + 1}`;
      const lockReason = `Cycle '${step.cycleId}' has 0 discovered related test files; lock externally observable behavior before breaking the cycle.`;
      groupOrders.push(makeLockOrder(lockId, step.files, totalLines, lockReason, ctx.evo.available ? score : undefined));
      prerequisites.push(lockId);
    }
    const requiresHumanApproval = step.blockedUnknownIds.length > 0;
    if (requiresHumanApproval) {
      prerequisites.push(`Human approval required for blocking unknown(s): ${step.blockedUnknownIds.join(", ")}`);
    }
    const churnNote = maxChurnCommits > 0 ? ` Evolution evidence: ${maxChurnCommits} recent commit(s).` : "";
    groupOrders.push({
      orderId: `wo-cycle-${idx + 1}`,
      ...(ctx.evo.available ? { priorityScore: score } : {}),
      recommendedMode: "refactor",
      recommendedIntent: "break_cycle",
      targetFiles: step.files,
      relatedTestFiles: relatedTests,
      estimatedBlastRadius: {
        fileCount: step.files.length + 1,
        estimatedLines: totalLines,
        riskLevel: requiresHumanApproval ? "high" : "medium",
      },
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
  steps: readonly SafeRefactorStep[],
  ctx: WorkOrderScoringContext,
): readonly ScoredOrderGroup[] {
  let lockSeq = 0;
  let refSeq = 0;
  const groups: ScoredOrderGroup[] = [];
  for (const step of steps) {
    if (isTestLikePath(step.file)) continue;
    const cx = ctx.cxByFile.get(step.file);
    const relatedTests = resolveRelatedTests([step.file], ctx);
    const { score, maxChurnCommits } = computeCalibratedScore([step.file], relatedTests.length, ctx);
    const hotspot = isHotspot(step, cx) || maxChurnCommits >= 4;
    const groupOrders: DraftWorkOrder[] = [];
    const prerequisites: string[] = [];
    if (hotspot && relatedTests.length === 0) {
      const lockId = `wo-lock-hotspot-${++lockSeq}`;
      const lockReason = `Hotspot '${step.file}' (${step.metrics.effectiveLines} effective lines) has 0 discovered related test files; add characterization tests first.`;
      groupOrders.push(makeLockOrder(lockId, [step.file], step.metrics.effectiveLines, lockReason, ctx.evo.available ? score : undefined));
      prerequisites.push(lockId);
    }
    const churnNote = maxChurnCommits > 0 ? ` Evolution evidence: ${maxChurnCommits} recent commit(s).` : "";
    const riskLevel = hotspot && (relatedTests.length === 0 || step.riskLevel === "medium") ? "medium" : step.riskLevel;
    groupOrders.push({
      orderId: `wo-refactor-${++refSeq}`,
      ...(ctx.evo.available ? { priorityScore: score } : {}),
      recommendedMode: "refactor",
      recommendedIntent: chooseIntent(step, cx),
      targetFiles: [step.file],
      relatedTestFiles: relatedTests,
      estimatedBlastRadius: {
        fileCount: hotspot ? 2 : 1,
        estimatedLines: step.metrics.effectiveLines,
        riskLevel,
      },
      prerequisites,
      requiresHumanApproval: false,
      blockingUnknownIds: [],
      acceptanceCriteria: [
        hotspot
          ? `Reduce effective lines/complexity of '${step.file}' with 0 new escape hatches.`
          : `Complete scoped cleanup of '${step.file}' with 0 new escape hatches.`,
        "Preserve Public API and pass all required verification gates.",
      ],
      rationale: `${step.rationale}${churnNote}`,
    });
    groups.push({ score, originalIndex: groups.length, orders: groupOrders });
  }
  return groups;
}

function buildBlockedGroups(
  blockedFiles: readonly BlockedRefactorFile[],
  ctx: WorkOrderScoringContext,
): readonly ScoredOrderGroup[] {
  let seq = 0;
  const groups: ScoredOrderGroup[] = [];
  for (const blocked of blockedFiles) {
    if (blocked.inCycle) continue;
    const relatedTests = resolveRelatedTests([blocked.file], ctx);
    const { score } = computeCalibratedScore([blocked.file], relatedTests.length, ctx);
    groups.push({
      score,
      originalIndex: groups.length,
      orders: [
        {
          orderId: `wo-blocked-${++seq}`,
          ...(ctx.evo.available ? { priorityScore: score } : {}),
          recommendedMode: "refactor",
          recommendedIntent: "general_refactor",
          targetFiles: [blocked.file],
          relatedTestFiles: relatedTests,
          estimatedBlastRadius: {
            fileCount: 1,
            estimatedLines: ctx.metricsByFile.get(blocked.file)?.effectiveLines ?? 0,
            riskLevel: "high",
          },
          prerequisites: [
            `Human review & explicit approval required for blocking unknown(s): ${blocked.blockingUnknownIds.join(", ")}`,
          ],
          requiresHumanApproval: true,
          blockingUnknownIds: blocked.blockingUnknownIds,
          acceptanceCriteria: [
            "Obtain explicit human approval bound to unknownId, sourceFingerprint, and scope before applying changes.",
            "Pass all required verification gates with 0 new escape hatches.",
          ],
          rationale: blocked.reasons.join(" "),
        },
      ],
    });
  }
  return groups;
}

export function buildRefactorWorkOrders(input: BuildWorkOrdersInput): readonly RefactorWorkOrder[] {
  const ctx = createWorkOrderScoringContext(input);
  const externalGroups =
    input.externalFindings !== undefined && input.externalFindings.length > 0
      ? buildExternalWorkOrderGroups(input.externalFindings, ctx)
      : [];
  const drafts: DraftWorkOrder[] = [
    ...flattenScoredGroups(buildCycleGroups(input.cycleBreakSteps, ctx), ctx.evo.available),
    ...(externalGroups.length > 0 ? flattenScoredGroups(externalGroups, true) : []),
    ...flattenScoredGroups(buildSafeGroups(input.safeSteps, ctx), ctx.evo.available),
    ...flattenScoredGroups(buildBlockedGroups(input.blockedFiles, ctx), ctx.evo.available),
    ...(input.extraGroups !== undefined ? flattenScoredGroups(input.extraGroups, ctx.evo.available) : []),
  ];
  return drafts.map((order, idx) => ({ ...order, priority: idx + 1 }));
}
