import type { GraphView } from "../../languages/contracts/public.js";
import { HOTSPOT_SCORE_FORMULA } from "../../modules/analysis/public.js";
import type {
  DependencyCycle,
  DependencyEdge,
  DependencyEdgeKind,
  DependencyGraphReport,
  FileMetrics,
  FileToPackageDependencyEdge,
  PackageDependencyEdge,
  SelfLoopEvidence,
} from "../../modules/analysis/public.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ProjectUnitAnalysisEntry } from "./types.js";

function compareMergedEdges(left: DependencyEdge, right: DependencyEdge): number {
  const fromCmp = compareWorkspacePaths(left.from, right.from);
  if (fromCmp !== 0) return fromCmp;
  const toCmp = compareWorkspacePaths(left.to, right.to);
  if (toCmp !== 0) return toCmp;
  if (left.kind !== right.kind) return left.kind === "runtime" ? -1 : 1;
  const lLine = left.detail?.position.line ?? 0;
  const rLine = right.detail?.position.line ?? 0;
  if (lLine !== rLine) return lLine - rLine;
  return (left.detail?.position.column ?? 0) - (right.detail?.position.column ?? 0);
}

function edgeDedupKey(edge: DependencyEdge, view: GraphView | undefined): string {
  if (view === "facts") {
    const line = edge.detail?.position.line ?? 0;
    const col = edge.detail?.position.column ?? 0;
    const form = edge.detail?.form ?? "";
    return `${edge.from}\0${edge.to}\0${edge.kind}\0${form}\0${line}:${col}`;
  }
  return `${edge.from}\0${edge.to}`;
}

function mergeEdgeIntoMap(
  edgeMap: Map<string, DependencyEdge>,
  edge: DependencyEdge,
  view: GraphView | undefined,
): void {
  const key = edgeDedupKey(edge, view);
  const existing = edgeMap.get(key);
  if (existing === undefined) {
    edgeMap.set(key, edge);
    return;
  }
  if (view === "facts") return;

  const kinds = new Set<DependencyEdgeKind>([
    ...(existing.edgeKinds ?? [existing.kind]),
    ...(edge.edgeKinds ?? [edge.kind]),
  ]);
  const hasRuntime = kinds.has("runtime");
  const sortedKinds: readonly DependencyEdgeKind[] = [
    ...(hasRuntime ? (["runtime"] as const) : []),
    ...(kinds.has("type-only") ? (["type-only"] as const) : []),
  ];
  edgeMap.set(key, {
    from: existing.from,
    to: existing.to,
    kind: hasRuntime ? "runtime" : "type-only",
    ...(view === "files" ? { edgeKinds: sortedKinds } : {}),
  });
}

function cycleSignature(cycle: DependencyCycle): string {
  return [...cycle.files].sort(compareWorkspacePaths).join("\0");
}

function orderEntriesByPrecedence(
  entries: readonly ProjectUnitAnalysisEntry[],
): readonly ProjectUnitAnalysisEntry[] {
  // Prefer full-control-plane units (e.g. TypeScript with allowJs: true) over restricted
  // read-only JS when both units inspect the same canonical WorkspacePath.
  return [...entries].sort((l, r) => {
    const lRank = l.language === "javascript" ? 1 : 0;
    const rRank = r.language === "javascript" ? 1 : 0;
    return lRank - rRank;
  });
}

interface MergeAccumulator {
  readonly fileMap: Map<WorkspacePath, FileMetrics>;
  readonly edgeMap: Map<string, DependencyEdge>;
  readonly cycleMap: Map<string, DependencyCycle>;
  readonly selfLoopMap: Map<WorkspacePath, SelfLoopEvidence>;
  readonly packageEdges: PackageDependencyEdge[];
  readonly fileToPackageEdges: FileToPackageDependencyEdge[];
  anyIncomplete: boolean;
}

function accumulateCyclesAndSelfLoops(
  acc: MergeAccumulator,
  entry: Extract<ProjectUnitAnalysisEntry, { readonly status: "ok" }>,
): void {
  const g = entry.dependencyGraph;
  const remappedCycleIds = new Map<string, string>();
  for (const cycle of g.cycles) {
    const sig = cycleSignature(cycle);
    const existing = acc.cycleMap.get(sig);
    if (existing !== undefined) {
      remappedCycleIds.set(cycle.id, existing.id);
    } else {
      const mergedId = `${entry.projectId}:${cycle.id}`;
      acc.cycleMap.set(sig, { ...cycle, id: mergedId });
      remappedCycleIds.set(cycle.id, mergedId);
    }
  }
  for (const loop of g.selfLoops ?? []) {
    if (acc.selfLoopMap.has(loop.file)) continue;
    const remapped =
      loop.nestedInCycleId !== undefined
        ? (remappedCycleIds.get(loop.nestedInCycleId) ?? `${entry.projectId}:${loop.nestedInCycleId}`)
        : undefined;
    acc.selfLoopMap.set(loop.file, {
      file: loop.file,
      edgeCount: loop.edgeCount,
      runtimeEdgeCount: loop.runtimeEdgeCount,
      typeOnlyEdgeCount: loop.typeOnlyEdgeCount,
      ...(remapped !== undefined ? { nestedInCycleId: remapped } : {}),
    });
  }
}

function accumulateEntry(
  acc: MergeAccumulator,
  entry: Extract<ProjectUnitAnalysisEntry, { readonly status: "ok" }>,
  view: GraphView | undefined,
): void {
  const g = entry.dependencyGraph;
  for (const file of g.files) {
    if (!acc.fileMap.has(file.path)) acc.fileMap.set(file.path, file);
  }
  for (const edge of g.edges) mergeEdgeIntoMap(acc.edgeMap, edge, view);
  accumulateCyclesAndSelfLoops(acc, entry);
  for (const edge of g.packageEdges ?? []) {
    acc.packageEdges.push({ ...edge, projectId: entry.projectId });
  }
  for (const edge of g.fileToPackageEdges ?? []) {
    acc.fileToPackageEdges.push({ ...edge, projectId: entry.projectId });
  }
  if (g.fileLevelImpactIncomplete === true) acc.anyIncomplete = true;
}

export function mergeDeduplicatedDependencyGraphs(
  entries: readonly ProjectUnitAnalysisEntry[],
  view: GraphView | undefined,
): DependencyGraphReport {
  const acc: MergeAccumulator = {
    fileMap: new Map(),
    edgeMap: new Map(),
    cycleMap: new Map(),
    selfLoopMap: new Map(),
    packageEdges: [],
    fileToPackageEdges: [],
    anyIncomplete: false,
  };

  for (const entry of orderEntriesByPrecedence(entries)) {
    if (entry.status === "ok") accumulateEntry(acc, entry, view);
  }

  const files = [...acc.fileMap.values()].sort((l, r) => compareWorkspacePaths(l.path, r.path));
  const edges = [...acc.edgeMap.values()].sort(compareMergedEdges);
  const cycles = [...acc.cycleMap.values()];
  const selfLoops = [...acc.selfLoopMap.values()].sort((l, r) =>
    compareWorkspacePaths(l.file, r.file),
  );
  const hotspots = [...files].sort((l, r) =>
    r.hotspotScore !== l.hotspotScore ? r.hotspotScore - l.hotspotScore : l.path.localeCompare(r.path),
  );
  const runtimeEdgeCount = edges.filter((edge) => edge.kind === "runtime").length;
  const cycleMembers = new Set<WorkspacePath>(cycles.flatMap((cycle) => cycle.files));

  return {
    graphGranularity: view === "packages" ? "package" : "file",
    ...(view !== undefined ? { view } : {}),
    hotspotFormula: HOTSPOT_SCORE_FORMULA,
    summary: {
      fileCount: files.length,
      edgeCount: edges.length,
      runtimeEdgeCount,
      typeOnlyEdgeCount: edges.length - runtimeEdgeCount,
      cycleCount: cycles.length,
      filesInCyclesCount: cycleMembers.size,
    },
    edges,
    cycles,
    ...(view !== undefined || selfLoops.length > 0 ? { selfLoops } : {}),
    ...(acc.packageEdges.length > 0 ? { packageEdges: acc.packageEdges } : {}),
    ...(acc.fileToPackageEdges.length > 0 ? { fileToPackageEdges: acc.fileToPackageEdges } : {}),
    ...(acc.anyIncomplete ? { fileLevelImpactIncomplete: true } : {}),
    files,
    hotspots,
  };
}
