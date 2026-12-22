import type {
  GraphView,
  RawFileDependencyFact,
  RawProjectAnalysisFacts,
} from "../../../languages/contracts/public.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { calculateHotspotScore } from "./metrics.js";
import { computePackageGranularityGraphReport } from "./packageGraphMetrics.js";
import { findStronglyConnectedCycles } from "./tarjan.js";
import { HOTSPOT_SCORE_FORMULA } from "./types.js";
import type {
  DependencyCycle,
  DependencyEdge,
  DependencyEdgeKind,
  DependencyGraphReport,
  FileMetrics,
  SelfLoopEvidence,
} from "./types.js";

export interface GraphViewUnavailableError {
  readonly code: "GRAPH_VIEW_UNAVAILABLE";
  readonly message: string;
}

function compareEdgesWithDetail(left: DependencyEdge, right: DependencyEdge): number {
  const fromCmp = compareWorkspacePaths(left.from, right.from);
  if (fromCmp !== 0) return fromCmp;
  const toCmp = compareWorkspacePaths(left.to, right.to);
  if (toCmp !== 0) return toCmp;
  if (left.kind !== right.kind) return left.kind === "runtime" ? -1 : 1;
  const leftLine = left.detail?.position.line ?? 0;
  const rightLine = right.detail?.position.line ?? 0;
  if (leftLine !== rightLine) return leftLine - rightLine;
  const leftCol = left.detail?.position.column ?? 0;
  const rightCol = right.detail?.position.column ?? 0;
  return leftCol - rightCol;
}

export function extractSelfLoopEvidence(
  edges: readonly DependencyEdge[],
  cycles: readonly DependencyCycle[],
): readonly SelfLoopEvidence[] {
  const cycleByFile = new Map<WorkspacePath, string>();
  for (const cycle of cycles) {
    if (cycle.isSelfLoop) continue;
    for (const file of cycle.files) {
      cycleByFile.set(file, cycle.id);
    }
  }

  const acc = new Map<WorkspacePath, { runtime: number; typeOnly: number }>();
  for (const edge of edges) {
    if (edge.from !== edge.to) continue;
    const entry = acc.get(edge.from) ?? { runtime: 0, typeOnly: 0 };
    if (edge.kind === "runtime") entry.runtime += 1;
    else entry.typeOnly += 1;
    acc.set(edge.from, entry);
  }

  return [...acc.entries()]
    .sort(([left], [right]) => compareWorkspacePaths(left, right))
    .map(([file, counts]): SelfLoopEvidence => {
      const nestedInCycleId = cycleByFile.get(file);
      return {
        file,
        edgeCount: counts.runtime + counts.typeOnly,
        runtimeEdgeCount: counts.runtime,
        typeOnlyEdgeCount: counts.typeOnly,
        ...(nestedInCycleId !== undefined ? { nestedInCycleId } : {}),
      };
    });
}

function mergeEdgesByEndpoint(
  edges: readonly RawFileDependencyFact[],
  includeEdgeKinds: boolean,
): readonly DependencyEdge[] {
  const grouped = new Map<
    string,
    { readonly from: WorkspacePath; readonly to: WorkspacePath; readonly kinds: Set<DependencyEdgeKind> }
  >();

  for (const edge of edges) {
    const key = `${edge.from}\0${edge.to}`;
    const existing = grouped.get(key);
    if (existing !== undefined) {
      existing.kinds.add(edge.kind);
    } else {
      grouped.set(key, { from: edge.from, to: edge.to, kinds: new Set([edge.kind]) });
    }
  }

  const merged: DependencyEdge[] = [...grouped.values()].map((entry) => {
    const hasRuntime = entry.kinds.has("runtime");
    const kind: DependencyEdgeKind = hasRuntime ? "runtime" : "type-only";
    const sortedKinds: readonly DependencyEdgeKind[] = [
      ...(hasRuntime ? (["runtime"] as const) : []),
      ...(entry.kinds.has("type-only") ? (["type-only"] as const) : []),
    ];
    return {
      from: entry.from,
      to: entry.to,
      kind,
      ...(includeEdgeKinds ? { edgeKinds: sortedKinds } : {}),
    };
  });

  merged.sort(compareEdgesWithDetail);
  return merged;
}

function projectRawFactsEdges(edges: readonly RawFileDependencyFact[]): readonly DependencyEdge[] {
  const projected: DependencyEdge[] = edges.map((edge) => ({
    from: edge.from,
    to: edge.to,
    kind: edge.kind,
    ...(edge.detail !== undefined ? { detail: edge.detail } : {}),
  }));
  projected.sort(compareEdgesWithDetail);
  return projected;
}

function computeFileMetricsFromEdges(
  sortedNodes: readonly WorkspacePath[],
  edges: readonly DependencyEdge[],
  effectiveLinesByFile: ReadonlyMap<WorkspacePath, number>,
  cycles: readonly DependencyCycle[],
): { readonly files: readonly FileMetrics[]; readonly filesInCyclesCount: number } {
  const cycleMembers = new Set<WorkspacePath>();
  for (const cycle of cycles) {
    for (const file of cycle.files) cycleMembers.add(file);
  }

  const fanIn = new Map<WorkspacePath, Set<WorkspacePath>>();
  const fanOut = new Map<WorkspacePath, Set<WorkspacePath>>();
  const runtimeFanIn = new Map<WorkspacePath, Set<WorkspacePath>>();
  const runtimeFanOut = new Map<WorkspacePath, Set<WorkspacePath>>();
  for (const node of sortedNodes) {
    fanIn.set(node, new Set());
    fanOut.set(node, new Set());
    runtimeFanIn.set(node, new Set());
    runtimeFanOut.set(node, new Set());
  }
  for (const edge of edges) {
    fanOut.get(edge.from)?.add(edge.to);
    fanIn.get(edge.to)?.add(edge.from);
    if (edge.kind === "runtime") {
      runtimeFanOut.get(edge.from)?.add(edge.to);
      runtimeFanIn.get(edge.to)?.add(edge.from);
    }
  }

  const files: FileMetrics[] = sortedNodes.map((filePath) => {
    const fIn = fanIn.get(filePath)?.size ?? 0;
    const fOut = fanOut.get(filePath)?.size ?? 0;
    const rIn = runtimeFanIn.get(filePath)?.size ?? 0;
    const rOut = runtimeFanOut.get(filePath)?.size ?? 0;
    const effectiveLines = effectiveLinesByFile.get(filePath) ?? 0;
    const inCycle = cycleMembers.has(filePath);
    return {
      path: filePath,
      fanIn: fIn,
      fanOut: fOut,
      runtimeFanIn: rIn,
      runtimeFanOut: rOut,
      effectiveLines,
      inCycle,
      hotspotScore: calculateHotspotScore(effectiveLines, fIn, fOut, inCycle),
    };
  });
  return { files, filesInCyclesCount: cycleMembers.size };
}

function buildFileGraphReport(
  facts: RawProjectAnalysisFacts,
  edges: readonly DependencyEdge[],
  view: GraphView | undefined,
): DependencyGraphReport {
  const uniqueNodeSet = new Set<WorkspacePath>(facts.files.map((item) => item.path));
  for (const edge of edges) {
    uniqueNodeSet.add(edge.from);
    uniqueNodeSet.add(edge.to);
  }
  const sortedNodes = [...uniqueNodeSet].sort(compareWorkspacePaths);
  const effectiveLinesByFile = new Map(facts.files.map((item) => [item.path, item.effectiveLines]));
  const cycles = findStronglyConnectedCycles(sortedNodes, edges);
  const selfLoops = extractSelfLoopEvidence(edges, cycles);
  const { files, filesInCyclesCount } = computeFileMetricsFromEdges(
    sortedNodes,
    edges,
    effectiveLinesByFile,
    cycles,
  );
  const hotspots = [...files].sort((left, right) =>
    right.hotspotScore !== left.hotspotScore
      ? right.hotspotScore - left.hotspotScore
      : compareWorkspacePaths(left.path, right.path),
  );
  const runtimeEdgeCount = edges.filter((edge) => edge.kind === "runtime").length;

  return {
    graphGranularity: facts.graphGranularity,
    ...(view !== undefined ? { view } : {}),
    hotspotFormula: HOTSPOT_SCORE_FORMULA,
    summary: {
      fileCount: sortedNodes.length,
      edgeCount: edges.length,
      runtimeEdgeCount,
      typeOnlyEdgeCount: edges.length - runtimeEdgeCount,
      cycleCount: cycles.length,
      filesInCyclesCount,
    },
    edges,
    cycles,
    ...(view !== undefined || selfLoops.length > 0 ? { selfLoops } : {}),
    files,
    hotspots,
  };
}

function buildPackageReportForFacts(
  facts: RawProjectAnalysisFacts,
  view: GraphView | undefined,
): DependencyGraphReport {
  const sortedNodes = [...new Set(facts.files.map((item) => item.path))].sort(compareWorkspacePaths);
  const effectiveLinesByFile = new Map(facts.files.map((item) => [item.path, item.effectiveLines]));
  const packageIdEntries = facts.files
    .filter((item): item is typeof item & { readonly packageId: string } => item.packageId !== undefined)
    .map((item) => [item.path, item.packageId] as const);

  return computePackageGranularityGraphReport({
    sortedNodes,
    edges: facts.dependencies,
    ...(facts.packageDependencies !== undefined
      ? { packageDependencies: facts.packageDependencies }
      : {}),
    ...(view !== undefined ? { view } : {}),
    effectiveLinesByFile,
    ...(packageIdEntries.length > 0 ? { packageIdByFile: new Map(packageIdEntries) } : {}),
    calculateScore: calculateHotspotScore,
  });
}

export function projectDependencyGraphView(
  facts: RawProjectAnalysisFacts,
  view?: GraphView,
): Result<DependencyGraphReport, GraphViewUnavailableError> {
  if (view === "packages") {
    if (facts.packageDependencies === undefined && facts.graphGranularity !== "package") {
      return err({
        code: "GRAPH_VIEW_UNAVAILABLE",
        message: `Project '${facts.projectId}' (${facts.languageId}) does not provide first-class package dependency facts; view 'packages' is unavailable.`,
      });
    }
    return ok(buildPackageReportForFacts(facts, "packages"));
  }

  if (view === "files" && facts.graphGranularity === "package" && facts.dependencies.length === 0) {
    return err({
      code: "GRAPH_VIEW_UNAVAILABLE",
      message: `Project '${facts.projectId}' (${facts.languageId}) only provides package-granularity imports (file -> package); exact file-to-file view 'files' is unavailable. Use view 'packages' or 'facts'.`,
    });
  }

  if (facts.graphGranularity === "package") {
    return ok(buildPackageReportForFacts(facts, view));
  }

  if (view === "facts") {
    return ok(buildFileGraphReport(facts, projectRawFactsEdges(facts.dependencies), "facts"));
  }
  if (view === "runtime") {
    const runtimeOnly = facts.dependencies.filter((edge) => edge.kind === "runtime");
    return ok(buildFileGraphReport(facts, mergeEdgesByEndpoint(runtimeOnly, false), "runtime"));
  }
  if (view === "files") {
    return ok(buildFileGraphReport(facts, mergeEdgesByEndpoint(facts.dependencies, true), "files"));
  }

  // Default (view === undefined): deduplicate endpoints for honest file graph (D-14) while
  // preserving the exact frozen v2.2 JSON key set (no extra view/edgeKinds keys).
  return ok(buildFileGraphReport(facts, mergeEdgesByEndpoint(facts.dependencies, false), undefined));
}
