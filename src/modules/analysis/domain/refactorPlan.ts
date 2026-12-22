import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { TypeDiagnosticsReport } from "./inspectionTypes.js";
import type {
  BlockedRefactorFile,
  BuildRefactorPlanInput,
  CycleBreakStep,
  RefactorPlanReport,
  SafeRefactorAction,
  SafeRefactorStep,
} from "./planTypes.js";
import type {
  DependencyCycle,
  DependencyEdge,
  FileMetrics,
  ResidualUnknown,
} from "./types.js";
import { buildRefactorWorkOrders } from "./workOrderEnricher.js";

export const REFACTOR_PLAN_ORDERING_STRATEGY =
  "Bottom-up dependency layers (leaf layer 0 first, descending hotspotScore within each layer). Files with blocking unknowns are strictly blocked; cyclic files require cycle-breaking prior to automated micro-refactors.";

const PLAN_LIMITATIONS: readonly string[] = [
  "Refactor plan ordering is derived purely from static dependency graph, static unknown findings, and optional static type diagnostics.",
  "A 'safe' step indicates no statically detected blocking unknowns or cycles; it does not mathematically prove zero runtime side effects.",
];

const HOTSPOT_LINES_THRESHOLD = 120;
const HOTSPOT_SCORE_THRESHOLD = 15;

interface UnknownIndex {
  readonly blockingByFile: ReadonlyMap<WorkspacePath, readonly ResidualUnknown[]>;
  readonly warningIdsByFile: ReadonlyMap<WorkspacePath, readonly string[]>;
}

function indexUnknowns(items: readonly ResidualUnknown[]): UnknownIndex {
  const blocking = new Map<WorkspacePath, ResidualUnknown[]>();
  const warnings = new Map<WorkspacePath, string[]>();

  for (const item of items) {
    if (item.severity === "blocking") {
      const list = blocking.get(item.file);
      if (list !== undefined) {
        list.push(item);
      } else {
        blocking.set(item.file, [item]);
      }
    } else if (item.severity === "warning") {
      const list = warnings.get(item.file);
      if (list !== undefined) {
        list.push(item.id);
      } else {
        warnings.set(item.file, [item.id]);
      }
    }
  }

  return { blockingByFile: blocking, warningIdsByFile: warnings };
}

function indexDiagnosticErrors(
  diagnostics: TypeDiagnosticsReport | undefined,
): ReadonlyMap<WorkspacePath, number> {
  const counts = new Map<WorkspacePath, number>();
  if (diagnostics === undefined) {
    return counts;
  }
  for (const item of diagnostics.diagnostics) {
    if (item.category === "error" && item.file !== null) {
      counts.set(item.file, (counts.get(item.file) ?? 0) + 1);
    }
  }
  return counts;
}

function indexComponentsByDirectory(
  files: readonly FileMetrics[],
  componentOfFile: ReadonlyMap<WorkspacePath, string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const componentsByDir = new Map<string, Set<string>>();
  for (const file of files) {
    const comp = componentOfFile.get(file.path);
    if (comp === undefined) continue;
    const slash = file.path.lastIndexOf("/");
    const dir = slash > 0 ? file.path.slice(0, slash) : ".";
    const set = componentsByDir.get(dir) ?? new Set<string>();
    set.add(comp);
    componentsByDir.set(dir, set);
  }
  return componentsByDir;
}

function buildComponentDeps(
  files: readonly FileMetrics[],
  edges: readonly DependencyEdge[],
  componentOfFile: ReadonlyMap<WorkspacePath, string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const componentDeps = new Map<string, Set<string>>();
  for (const componentId of componentOfFile.values()) {
    if (!componentDeps.has(componentId)) componentDeps.set(componentId, new Set<string>());
  }
  const componentsByDir = indexComponentsByDirectory(files, componentOfFile);
  for (const edge of edges) {
    const fromComp = componentOfFile.get(edge.from);
    if (fromComp === undefined) continue;
    const toComp = componentOfFile.get(edge.to);
    const targets = toComp !== undefined ? [toComp] : [...(componentsByDir.get(edge.to) ?? [])];
    for (const targetComp of targets) {
      if (fromComp !== targetComp) componentDeps.get(fromComp)?.add(targetComp);
    }
  }
  return componentDeps;
}

function computeFileLayers(
  files: readonly FileMetrics[],
  edges: readonly DependencyEdge[],
  cycles: readonly DependencyCycle[],
): ReadonlyMap<WorkspacePath, number> {
  const componentOfFile = new Map<WorkspacePath, string>();
  for (const cycle of cycles) {
    for (const member of cycle.files) componentOfFile.set(member, cycle.id);
  }
  for (const file of files) {
    if (!componentOfFile.has(file.path)) componentOfFile.set(file.path, `file:${file.path}`);
  }

  const componentDeps = buildComponentDeps(files, edges, componentOfFile);
  const layerMemo = new Map<string, number>();
  const visiting = new Set<string>();

  function resolveLayer(compId: string): number {
    const cached = layerMemo.get(compId);
    if (cached !== undefined) return cached;
    if (visiting.has(compId)) return 0;
    visiting.add(compId);
    let maxDepLayer = -1;
    for (const dep of componentDeps.get(compId) ?? []) {
      maxDepLayer = Math.max(maxDepLayer, resolveLayer(dep));
    }
    visiting.delete(compId);
    const layer = maxDepLayer + 1;
    layerMemo.set(compId, layer);
    return layer;
  }

  const fileLayers = new Map<WorkspacePath, number>();
  for (const file of files) {
    fileLayers.set(file.path, resolveLayer(componentOfFile.get(file.path) ?? `file:${file.path}`));
  }
  return fileLayers;
}

function buildBlockedFiles(
  blockingByFile: ReadonlyMap<WorkspacePath, readonly ResidualUnknown[]>,
  cycleMembers: ReadonlySet<WorkspacePath>,
): readonly BlockedRefactorFile[] {
  const sortedFiles = [...blockingByFile.keys()].sort(compareWorkspacePaths);
  return sortedFiles.map((file) => {
    const unknowns = blockingByFile.get(file) ?? [];
    const reasons = [...new Set(unknowns.map((item) => item.reason))];
    const suggestedActions = [...new Set(unknowns.map((item) => item.suggestedAction))];
    return {
      file,
      status: "blocked",
      inCycle: cycleMembers.has(file),
      blockingUnknownIds: unknowns.map((item) => item.id),
      reasons,
      suggestedActions,
    };
  });
}

function buildCycleBreakSteps(
  cycles: readonly DependencyCycle[],
  blockingByFile: ReadonlyMap<WorkspacePath, readonly ResidualUnknown[]>,
): readonly CycleBreakStep[] {
  return cycles.map((cycle) => {
    const blockedMemberFiles: WorkspacePath[] = [];
    const blockedUnknownIds: string[] = [];

    for (const member of cycle.files) {
      const blocking = blockingByFile.get(member);
      if (blocking !== undefined && blocking.length > 0) {
        blockedMemberFiles.push(member);
        for (const item of blocking) {
          blockedUnknownIds.push(item.id);
        }
      }
    }

    const baseRationale = cycle.isSelfLoop
      ? `Break self-referential cycle in '${cycle.files[0] ?? "unknown"}' before automated micro-refactoring.`
      : `Break ${cycle.files.length}-file dependency cycle (${cycle.runtimeEdgeCount} runtime, ${cycle.typeOnlyEdgeCount} type-only edges) before automated micro-refactoring.`;
    const rationale =
      blockedMemberFiles.length > 0
        ? `${baseRationale} Warning: ${blockedMemberFiles.length} cycle member(s) also have blocking unknowns that require manual review first.`
        : baseRationale;

    return {
      stepId: `break-cycle:${cycle.id}`,
      cycleId: cycle.id,
      action: "break_cycle",
      files: cycle.files,
      isSelfLoop: cycle.isSelfLoop,
      edgeCount: cycle.edgeCount,
      runtimeEdgeCount: cycle.runtimeEdgeCount,
      typeOnlyEdgeCount: cycle.typeOnlyEdgeCount,
      blockedMemberFiles,
      blockedUnknownIds,
      rationale,
    };
  });
}

function chooseSafeAction(file: FileMetrics, layer: number): SafeRefactorAction {
  if (
    file.effectiveLines >= HOTSPOT_LINES_THRESHOLD ||
    file.hotspotScore >= HOTSPOT_SCORE_THRESHOLD
  ) {
    return "extract_or_split_hotspot";
  }
  if (layer === 0) {
    return "stabilize_leaf_module";
  }
  return "tidy_module";
}

function buildSafeSteps(
  files: readonly FileMetrics[],
  fileLayers: ReadonlyMap<WorkspacePath, number>,
  cycleMembers: ReadonlySet<WorkspacePath>,
  unknownIndex: UnknownIndex,
  diagnosticErrorsByFile: ReadonlyMap<WorkspacePath, number>,
): readonly SafeRefactorStep[] {
  const candidates = files
    .filter((file) => !unknownIndex.blockingByFile.has(file.path) && !cycleMembers.has(file.path))
    .map((file) => ({ file, layer: fileLayers.get(file.path) ?? 0 }));

  candidates.sort((left, right) => {
    if (left.layer !== right.layer) {
      return left.layer - right.layer;
    }
    if (right.file.hotspotScore !== left.file.hotspotScore) {
      return right.file.hotspotScore - left.file.hotspotScore;
    }
    return compareWorkspacePaths(left.file.path, right.file.path);
  });

  return candidates.map(({ file, layer }, index) => {
    const order = index + 1;
    const action = chooseSafeAction(file, layer);
    const cautionUnknownIds = unknownIndex.warningIdsByFile.get(file.path) ?? [];
    const diagnosticErrorCount = diagnosticErrorsByFile.get(file.path) ?? 0;
    const riskLevel = cautionUnknownIds.length > 0 || diagnosticErrorCount > 0 ? "medium" : "low";
    const cautionNote =
      cautionUnknownIds.length > 0
        ? ` Contains ${cautionUnknownIds.length} warning unknown(s) to verify during extraction.`
        : "";
    const rationale = `Layer ${layer} acyclic module (fanIn=${file.fanIn}, fanOut=${file.fanOut}, hotspotScore=${file.hotspotScore}).${cautionNote}`;

    return {
      stepId: `safe:${order}:${file.path}`,
      order,
      action,
      file: file.path,
      layer,
      riskLevel,
      metrics: {
        effectiveLines: file.effectiveLines,
        fanIn: file.fanIn,
        fanOut: file.fanOut,
        hotspotScore: file.hotspotScore,
      },
      cautionUnknownIds,
      diagnosticErrorCount,
      rationale,
    };
  });
}

export function buildRefactorPlan(input: BuildRefactorPlanInput): RefactorPlanReport {
  const unknownIndex = indexUnknowns(input.unknowns.items);
  const diagnosticErrorsByFile = indexDiagnosticErrors(input.diagnostics);
  const cycleMembers = new Set<WorkspacePath>();
  for (const cycle of input.dependencyGraph.cycles) {
    for (const file of cycle.files) {
      cycleMembers.add(file);
    }
  }

  const fileLayers = computeFileLayers(
    input.dependencyGraph.files,
    input.dependencyGraph.edges,
    input.dependencyGraph.cycles,
  );
  const blockedFiles = buildBlockedFiles(unknownIndex.blockingByFile, cycleMembers);
  const cycleBreakSteps = buildCycleBreakSteps(
    input.dependencyGraph.cycles,
    unknownIndex.blockingByFile,
  );
  const safeSteps = buildSafeSteps(
    input.dependencyGraph.files,
    fileLayers,
    cycleMembers,
    unknownIndex,
    diagnosticErrorsByFile,
  );

  const workOrders = buildRefactorWorkOrders({
    dependencyGraph: input.dependencyGraph,
    safeSteps,
    cycleBreakSteps,
    blockedFiles,
    ...(input.architectureFitness !== undefined
      ? { architectureFitness: input.architectureFitness }
      : {}),
    ...(input.relatedTestFilesByFile !== undefined
      ? { relatedTestFilesByFile: input.relatedTestFilesByFile }
      : {}),
    ...(input.evolution !== undefined ? { evolution: input.evolution } : {}),
    ...(input.externalFindings !== undefined
      ? { externalFindings: input.externalFindings }
      : {}),
  });

  return {
    orderingStrategy: REFACTOR_PLAN_ORDERING_STRATEGY,
    summary: {
      totalFiles: input.dependencyGraph.files.length,
      safeStepCount: safeSteps.length,
      cycleBreakStepCount: cycleBreakSteps.length,
      blockedFileCount: blockedFiles.length,
      hasBlockingUnknowns: blockedFiles.length > 0,
      hasCycles: cycleBreakSteps.length > 0,
      diagnosticErrorCount: input.diagnostics?.summary.errorCount ?? 0,
    },
    safeSteps,
    cycleBreakSteps,
    blockedFiles,
    workOrders,
    limitations: PLAN_LIMITATIONS,
  };
}
