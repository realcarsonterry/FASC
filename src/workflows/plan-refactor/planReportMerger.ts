import { REFACTOR_PLAN_ORDERING_STRATEGY } from "../../modules/analysis/public.js";
import type {
  BlockedRefactorFile,
  CycleBreakStep,
  DependencyGraphSummary,
  RefactorPlanReport,
  RefactorWorkOrder,
  SafeRefactorStep,
  TypeDiagnostic,
  TypeDiagnosticsReport,
  UnknownCategory,
  UnknownScanSummary,
} from "../../modules/analysis/public.js";
import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { LanguageId, ProjectUnitId } from "../../shared/languageId.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ProjectUnitPlanEntry } from "./types.js";

function buildSharedContractPrereqs(
  projectId: ProjectUnitId,
  targetFiles: readonly WorkspacePath[],
  contractSummary: ContractDiscoveryReport,
): readonly string[] {
  const projectsByAsset = new Map<WorkspacePath, Set<ProjectUnitId>>();
  const assetsByFile = new Map<WorkspacePath, Set<WorkspacePath>>();

  for (const link of contractSummary.impactLinks) {
    let pSet = projectsByAsset.get(link.assetPath);
    if (pSet === undefined) {
      pSet = new Set();
      projectsByAsset.set(link.assetPath, pSet);
    }
    pSet.add(link.projectId);

    let aSet = assetsByFile.get(link.file);
    if (aSet === undefined) {
      aSet = new Set();
      assetsByFile.set(link.file, aSet);
    }
    aSet.add(link.assetPath);
  }

  const hints = new Set<string>();
  for (const file of targetFiles) {
    for (const assetPath of assetsByFile.get(file) ?? []) {
      const linkedProjects = projectsByAsset.get(assetPath);
      if (linkedProjects === undefined || linkedProjects.size < 2) continue;
      const others = [...linkedProjects].filter((id) => id !== projectId).sort();
      hints.add(
        `Lock contract/producer characterization tests for shared contract '${assetPath}' (co-referenced by ${others.join(", ")}) before modifying consumer '${projectId}'.`,
      );
    }
  }
  return [...hints].sort();
}

function mergeWorkOrders(
  entries: readonly ProjectUnitPlanEntry[],
  contractSummary: ContractDiscoveryReport,
): readonly RefactorWorkOrder[] {
  const collected: RefactorWorkOrder[] = [];
  for (const entry of entries) {
    if (entry.status !== "ok") continue;
    for (const order of entry.plan.workOrders) {
      const contractPrereqs = buildSharedContractPrereqs(
        entry.projectId,
        order.targetFiles,
        contractSummary,
      );
      collected.push({
        ...order,
        orderId: `${entry.projectId}:${order.orderId}`,
        projectId: entry.projectId,
        language: entry.language,
        prerequisites: [...new Set([...order.prerequisites, ...contractPrereqs])],
      });
    }
  }

  collected.sort((left, right) => {
    const modeRank = (m: RefactorWorkOrder["recommendedMode"]): number => (m === "lock_behavior" ? 0 : 1);
    const modeCmp = modeRank(left.recommendedMode) - modeRank(right.recommendedMode);
    if (modeCmp !== 0) return modeCmp;
    if (
      left.priorityScore !== undefined &&
      right.priorityScore !== undefined &&
      right.priorityScore !== left.priorityScore
    ) {
      return right.priorityScore - left.priorityScore;
    }
    if (left.priority !== right.priority) return left.priority - right.priority;
    return left.orderId.localeCompare(right.orderId);
  });

  return collected.map((order, idx) => ({ ...order, priority: idx + 1 }));
}

export function mergeUnknownSummaries(
  entries: readonly ProjectUnitPlanEntry[],
  contractSummary: ContractDiscoveryReport,
): UnknownScanSummary {
  const bySeverity = { blocking: 0, warning: 0, info: 0 };
  const byCategory: Record<UnknownCategory, number> = {
    dynamic_import: 0,
    dynamic_execution: 0,
    metaprogramming: 0,
    unresolved_import: 0,
    type_bypass: 0,
    unsupported_syntax: 0,
    cross_language_boundary: 0,
    eval_call: 0,
    new_function: 0,
    explicit_any: 0,
  };
  let total = 0;

  for (const entry of entries) {
    if (entry.status !== "ok") continue;
    total += entry.unknownsSummary.total;
    bySeverity.blocking += entry.unknownsSummary.bySeverity.blocking;
    bySeverity.warning += entry.unknownsSummary.bySeverity.warning;
    bySeverity.info += entry.unknownsSummary.bySeverity.info;
    for (const key of Object.keys(byCategory) as UnknownCategory[]) {
      byCategory[key] += entry.unknownsSummary.byCategory[key];
    }
  }

  for (const unk of contractSummary.unknowns) {
    total += 1;
    bySeverity[unk.severity] += 1;
    byCategory[unk.category] += 1;
  }

  return { total, bySeverity, byCategory };
}

function mergeDiagnosticsReports(entries: readonly ProjectUnitPlanEntry[]): TypeDiagnosticsReport {
  let errorCount = 0;
  let warningCount = 0;
  let suggestionCount = 0;
  let messageCount = 0;
  const diagnostics: TypeDiagnostic[] = [];

  for (const entry of entries) {
    if (entry.status !== "ok") continue;
    errorCount += entry.diagnostics.summary.errorCount;
    warningCount += entry.diagnostics.summary.warningCount;
    suggestionCount += entry.diagnostics.summary.suggestionCount;
    messageCount += entry.diagnostics.summary.messageCount;
    diagnostics.push(...entry.diagnostics.diagnostics);
  }

  const firstOk = entries.find((entry) => entry.status === "ok");
  return {
    languageId: (firstOk?.language ?? "typescript") as LanguageId,
    projectId: (firstOk?.projectId ?? "typescript:.") as ProjectUnitId,
    analyzer: { name: "multi-project", version: "1.0" },
    summary: {
      total: diagnostics.length,
      errorCount,
      warningCount,
      suggestionCount,
      messageCount,
    },
    diagnostics,
  };
}

export function mergePlanArtifacts(
  entries: readonly ProjectUnitPlanEntry[],
  contractSummary: ContractDiscoveryReport,
): {
  readonly depSummary: DependencyGraphSummary;
  readonly diagnostics: TypeDiagnosticsReport;
  readonly plan: RefactorPlanReport;
} {
  let fileCount = 0;
  let edgeCount = 0;
  let runtimeEdgeCount = 0;
  let typeOnlyEdgeCount = 0;
  let cycleCount = 0;
  let filesInCyclesCount = 0;
  const safeSteps: SafeRefactorStep[] = [];
  const cycleBreakSteps: CycleBreakStep[] = [];
  const blockedFiles: BlockedRefactorFile[] = [];
  const planLimits = new Set<string>();

  for (const entry of entries) {
    if (entry.status !== "ok") continue;
    fileCount += entry.dependencyGraphSummary.fileCount;
    edgeCount += entry.dependencyGraphSummary.edgeCount;
    runtimeEdgeCount += entry.dependencyGraphSummary.runtimeEdgeCount;
    typeOnlyEdgeCount += entry.dependencyGraphSummary.typeOnlyEdgeCount;
    cycleCount += entry.dependencyGraphSummary.cycleCount;
    filesInCyclesCount += entry.dependencyGraphSummary.filesInCyclesCount;
    safeSteps.push(...entry.plan.safeSteps);
    cycleBreakSteps.push(...entry.plan.cycleBreakSteps);
    blockedFiles.push(...entry.plan.blockedFiles);
    for (const lim of entry.plan.limitations) planLimits.add(lim);
  }

  const diagnostics = mergeDiagnosticsReports(entries);
  const workOrders = mergeWorkOrders(entries, contractSummary);
  return {
    depSummary: { fileCount, edgeCount, runtimeEdgeCount, typeOnlyEdgeCount, cycleCount, filesInCyclesCount },
    diagnostics,
    plan: {
      orderingStrategy: REFACTOR_PLAN_ORDERING_STRATEGY,
      summary: {
        totalFiles: fileCount,
        safeStepCount: safeSteps.length,
        cycleBreakStepCount: cycleBreakSteps.length,
        blockedFileCount: blockedFiles.length,
        hasBlockingUnknowns: blockedFiles.length > 0,
        hasCycles: cycleCount > 0,
        diagnosticErrorCount: diagnostics.summary.errorCount,
      },
      safeSteps,
      cycleBreakSteps,
      blockedFiles,
      workOrders,
      limitations: [...planLimits],
    },
  };
}
