import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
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
}

type DraftWorkOrder = Omit<RefactorWorkOrder, "priority">;

function isTestLikePath(filePath: WorkspacePath): boolean {
  const segs = filePath.toLowerCase().split("/");
  return (
    segs.some((seg) => seg === "__tests__" || seg === "test" || seg === "tests") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(segs[segs.length - 1] ?? "")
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

function makeLockOrder(orderId: string, targetFiles: readonly WorkspacePath[], lines: number, rationale: string): DraftWorkOrder {
  return {
    orderId,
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

function appendCycleOrders(orders: DraftWorkOrder[], input: BuildWorkOrdersInput, metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>): void {
  const totalCycles = input.cycleBreakSteps.length;
  input.cycleBreakSteps.forEach((step, idx) => {
    const relatedTests = resolveRelatedTests(step.files, input.relatedTestFilesByFile, input.dependencyGraph);
    const totalLines = step.files.reduce((s, f) => s + (metricsByFile.get(f)?.effectiveLines ?? 0), 0);
    const prerequisites: string[] = [];
    if (relatedTests.length === 0) {
      const lockId = `wo-lock-cycle-${idx + 1}`;
      orders.push(makeLockOrder(lockId, step.files, totalLines, `Cycle '${step.cycleId}' has 0 discovered related test files; lock externally observable behavior before breaking the cycle.`));
      prerequisites.push(lockId);
    }
    const requiresHumanApproval = step.blockedUnknownIds.length > 0;
    if (requiresHumanApproval) prerequisites.push(`Human approval required for blocking unknown(s): ${step.blockedUnknownIds.join(", ")}`);
    orders.push({
      orderId: `wo-cycle-${idx + 1}`,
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
      rationale: step.rationale,
    });
  });
}

function appendSafeOrders(orders: DraftWorkOrder[], input: BuildWorkOrdersInput, cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>): void {
  let lockSeq = 0;
  let refSeq = 0;
  for (const step of input.safeSteps) {
    if (isTestLikePath(step.file)) continue;
    const cx = cxByFile.get(step.file);
    const relatedTests = resolveRelatedTests([step.file], input.relatedTestFilesByFile, input.dependencyGraph);
    const hotspot = isHotspot(step, cx);
    const prerequisites: string[] = [];
    if (hotspot && relatedTests.length === 0) {
      const lockId = `wo-lock-hotspot-${++lockSeq}`;
      orders.push(makeLockOrder(lockId, [step.file], step.metrics.effectiveLines, `Hotspot '${step.file}' (${step.metrics.effectiveLines} effective lines) has 0 discovered related test files; add characterization tests first.`));
      prerequisites.push(lockId);
    }
    orders.push({
      orderId: `wo-refactor-${++refSeq}`,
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
      rationale: step.rationale,
    });
  }
}

function appendBlockedOrders(orders: DraftWorkOrder[], input: BuildWorkOrdersInput, metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>): void {
  let seq = 0;
  for (const blocked of input.blockedFiles) {
    if (blocked.inCycle) continue;
    orders.push({
      orderId: `wo-blocked-${++seq}`,
      recommendedMode: "refactor",
      recommendedIntent: "general_refactor",
      targetFiles: [blocked.file],
      relatedTestFiles: resolveRelatedTests([blocked.file], input.relatedTestFilesByFile, input.dependencyGraph),
      estimatedBlastRadius: { fileCount: 1, estimatedLines: metricsByFile.get(blocked.file)?.effectiveLines ?? 0, riskLevel: "high" },
      prerequisites: [`Human review & explicit approval required for blocking unknown(s): ${blocked.blockingUnknownIds.join(", ")}`],
      requiresHumanApproval: true,
      blockingUnknownIds: blocked.blockingUnknownIds,
      acceptanceCriteria: [
        "Obtain explicit human approval bound to unknownId, sourceFingerprint, and scope before applying changes.",
        "Pass all required verification gates with 0 new escape hatches.",
      ],
      rationale: blocked.reasons.join(" "),
    });
  }
}

export function buildRefactorWorkOrders(input: BuildWorkOrdersInput): readonly RefactorWorkOrder[] {
  const metricsByFile = new Map(input.dependencyGraph.files.map((item) => [item.path, item]));
  const cxByFile = new Map((input.architectureFitness?.fileComplexity ?? []).map((c) => [c.file, c]));
  const drafts: DraftWorkOrder[] = [];
  appendCycleOrders(drafts, input, metricsByFile);
  appendSafeOrders(drafts, input, cxByFile);
  appendBlockedOrders(drafts, input, metricsByFile);
  return drafts.map((order, idx) => ({ ...order, priority: idx + 1 }));
}
