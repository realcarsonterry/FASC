import { compareSymbolIds } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  CohesiveCluster,
  CycleBreakHint,
  RefactorSliceAdvice,
  RefactorSliceAdvisorInput,
  SharedStateBottleneck,
  SliceCycleContext,
  SliceCycleSymbolEdge,
  SliceInternalEdge,
  SliceSymbolNode,
} from "./refactorSliceTypes.js";
import { buildSliceClosureCandidates } from "./sliceClosureCandidateBuilder.js";

function buildAdjacency(edges: readonly SliceInternalEdge[], validIds: ReadonlySet<SymbolId>) {
  const forward = new Map<SymbolId, Set<SymbolId>>();
  const reverse = new Map<SymbolId, Set<SymbolId>>();
  for (const { fromSymbolId, toSymbolId } of edges) {
    if (fromSymbolId === toSymbolId || !validIds.has(fromSymbolId) || !validIds.has(toSymbolId)) continue;
    (forward.get(fromSymbolId) ?? forward.set(fromSymbolId, new Set()).get(fromSymbolId))?.add(toSymbolId);
    (reverse.get(toSymbolId) ?? reverse.set(toSymbolId, new Set()).get(toSymbolId))?.add(fromSymbolId);
  }
  return { forward, reverse };
}

function collectReachable(
  starts: readonly SymbolId[],
  forward: ReadonlyMap<SymbolId, ReadonlySet<SymbolId>>,
  stopAt: ReadonlySet<SymbolId>,
): ReadonlySet<SymbolId> {
  const visited = new Set<SymbolId>();
  const queue = [...starts];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    for (const next of forward.get(current) ?? []) {
      if (visited.has(next) || stopAt.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }
  return visited;
}

function extractConnectedComponent(
  startId: SymbolId,
  byId: ReadonlyMap<SymbolId, SliceSymbolNode>,
  undirected: ReadonlyMap<SymbolId, ReadonlySet<SymbolId>>,
  visited: Set<SymbolId>,
): SliceSymbolNode[] {
  const comp: SliceSymbolNode[] = [];
  const stack: SymbolId[] = [startId];
  visited.add(startId);
  while (stack.length > 0) {
    const curr = stack.pop();
    if (curr === undefined) continue;
    const node = byId.get(curr);
    if (node !== undefined) comp.push(node);
    for (const nb of undirected.get(curr) ?? []) {
      if (!visited.has(nb)) {
        visited.add(nb);
        stack.push(nb);
      }
    }
  }
  return comp.sort((a, b) => compareSymbolIds(a.symbolId, b.symbolId));
}

function groupExportedSeeds(
  exportedSeeds: readonly SliceSymbolNode[],
  forward: ReadonlyMap<SymbolId, ReadonlySet<SymbolId>>,
  mutableIds: ReadonlySet<SymbolId>,
): readonly (readonly SliceSymbolNode[])[] {
  const byId = new Map(exportedSeeds.map((n) => [n.symbolId, n]));
  const undirected = new Map<SymbolId, Set<SymbolId>>(exportedSeeds.map((s) => [s.symbolId, new Set()]));
  for (const seed of exportedSeeds) {
    if (mutableIds.has(seed.symbolId)) continue;
    for (const target of forward.get(seed.symbolId) ?? []) {
      if (byId.has(target) && !mutableIds.has(target)) {
        undirected.get(seed.symbolId)?.add(target);
        undirected.get(target)?.add(seed.symbolId);
      }
    }
  }
  const visited = new Set<SymbolId>();
  const groups: SliceSymbolNode[][] = [];
  for (const seed of exportedSeeds) {
    if (!visited.has(seed.symbolId)) {
      groups.push(extractConnectedComponent(seed.symbolId, byId, undirected, visited));
    }
  }
  return groups;
}

function buildTargetStem(file: WorkspacePath, seeds: readonly SliceSymbolNode[]): string {
  const base = (file.split("/").pop() ?? "module").replace(/\.[^.]+$/, "");
  const primary = [...seeds].sort((a, b) => b.effectiveLines - a.effectiveLines || a.name.localeCompare(b.name))[0];
  const raw = (primary?.name ?? "extracted").replace(/[^a-zA-Z0-9]+/g, "");
  const camel = raw.length > 0 ? `${raw[0]?.toLowerCase() ?? "m"}${raw.slice(1)}` : "extracted";
  return camel.toLowerCase() === base.toLowerCase() ? `${camel}Module` : camel;
}

function namesOf(ids: readonly SymbolId[], byId: ReadonlyMap<SymbolId, SliceSymbolNode>): readonly string[] {
  return ids.map((id) => byId.get(id)?.name).filter((n): n is string => n !== undefined);
}

function detectBottlenecks(
  symbols: readonly SliceSymbolNode[],
  byId: ReadonlyMap<SymbolId, SliceSymbolNode>,
  reverse: ReadonlyMap<SymbolId, ReadonlySet<SymbolId>>,
  helperOwners: ReadonlyMap<SymbolId, ReadonlySet<number>>,
  groups: readonly (readonly SliceSymbolNode[])[],
): readonly SharedStateBottleneck[] {
  const list: SharedStateBottleneck[] = [];
  for (const node of symbols) {
    if (node.hasMutableModuleState) {
      const deps = [...(reverse.get(node.symbolId) ?? [])].sort(compareSymbolIds);
      list.push({
        symbolId: node.symbolId,
        name: node.name,
        kind: node.kind,
        bottleneckKind: "mutable_module_state",
        dependentSymbolIds: deps,
        dependentSymbolNames: namesOf(deps, byId),
        suggestion: "Module-level mutable state couples callers; parameterize or inject an explicit state/store collaborator before extracting.",
      });
      continue;
    }
    const owners = helperOwners.get(node.symbolId);
    if (!node.isExported && owners !== undefined && owners.size >= 2) {
      const deps = [...new Set([...owners].flatMap((i) => (groups[i] ?? []).map((s) => s.symbolId)))].sort(compareSymbolIds);
      list.push({
        symbolId: node.symbolId,
        name: node.name,
        kind: node.kind,
        bottleneckKind: "shared_private_helper",
        dependentSymbolIds: deps,
        dependentSymbolNames: namesOf(deps, byId),
        suggestion: "Shared private helper is used by multiple clusters; extract it to a lower-level shared helper module or pass as a dependency first.",
      });
    }
  }
  return list.sort((a, b) =>
    a.bottleneckKind !== b.bottleneckKind
      ? a.bottleneckKind === "mutable_module_state" ? -1 : 1
      : b.dependentSymbolIds.length - a.dependentSymbolIds.length || compareSymbolIds(a.symbolId, b.symbolId),
  );
}

function pickMinimalCycleEdge(edges: readonly SliceCycleSymbolEdge[]): SliceCycleSymbolEdge | null {
  return [...edges].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "type-only" ? -1 : 1;
    const diff = (a.importedSymbols.length || 9999) - (b.importedSymbols.length || 9999);
    return diff !== 0 ? diff : compareWorkspacePaths(a.fromFile, b.fromFile) || compareWorkspacePaths(a.toFile, b.toFile);
  })[0] ?? null;
}

function buildCycleHints(cycles: readonly SliceCycleContext[]): readonly CycleBreakHint[] {
  return cycles.flatMap((cycle) => {
    const cut = pickMinimalCycleEdge(cycle.symbolEdges);
    if (cut === null) return [];
    const symList = cut.importedSymbols.length > 0 ? cut.importedSymbols.join(", ") : "<module-level import>";
    return [{
      cycleId: cycle.cycleId,
      cycleFiles: cycle.files,
      minimalCutFrom: cut.fromFile,
      minimalCutTo: cut.toFile,
      edgeKind: cut.kind,
      symbolsToExtract: cut.importedSymbols,
      suggestion: cut.kind === "type-only"
        ? `Extract shared type/interface contract (${symList}) from '${cut.toFile}' into an independent contracts file to break '${cycle.cycleId}' with zero runtime coupling.`
        : `Extract minimal runtime dependency (${symList}) from '${cut.toFile}' into a lower-layer leaf module so '${cut.fromFile}' no longer cycles back to '${cut.toFile}'.`,
    }];
  });
}

export function adviseRefactorSlice(input: RefactorSliceAdvisorInput): RefactorSliceAdvice {
  const byId = new Map(input.symbols.map((n) => [n.symbolId, n]));
  const { forward, reverse } = buildAdjacency(input.internalEdges, new Set(byId.keys()));
  const mutableIds = new Set(input.symbols.filter((n) => n.hasMutableModuleState).map((n) => n.symbolId));
  const exportedSeeds = input.symbols
    .filter((n) => n.isExported && !n.hasMutableModuleState)
    .sort((a, b) => compareSymbolIds(a.symbolId, b.symbolId));
  const groups = groupExportedSeeds(exportedSeeds, forward, mutableIds);
  const stopAt = new Set(exportedSeeds.map((n) => n.symbolId));
  const helperOwners = new Map<SymbolId, Set<number>>();
  const groupPrivate = groups.map((seeds, idx) => {
    const owned = new Set<SymbolId>();
    for (const id of collectReachable(seeds.map((n) => n.symbolId), forward, stopAt)) {
      const target = byId.get(id);
      if (target !== undefined && !target.isExported && !target.hasMutableModuleState) {
        owned.add(id);
        (helperOwners.get(id) ?? helperOwners.set(id, new Set()).get(id))?.add(idx);
      }
    }
    return owned;
  });

  const rawClusters = groups.map((seeds, idx) => {
    const exclusive = [...(groupPrivate[idx] ?? [])].filter((id) => (helperOwners.get(id)?.size ?? 0) === 1).sort(compareSymbolIds);
    const estimatedLines = seeds.reduce((s, n) => s + n.effectiveLines, 0) + exclusive.reduce((s, id) => s + (byId.get(id)?.effectiveLines ?? 0), 0);
    const touchesMutable = seeds.some((s) => [...(forward.get(s.symbolId) ?? [])].some((d) => mutableIds.has(d)));
    const note = touchesMutable ? " Touches module-level mutable state; inject state parameter first." : "";
    return {
      seedSymbols: seeds.map((n) => n.symbolId),
      seedNames: seeds.map((n) => n.name),
      exclusivePrivateHelpers: exclusive,
      exclusivePrivateHelperNames: namesOf(exclusive, byId),
      estimatedLines,
      suggestedTargetStem: buildTargetStem(input.file, seeds),
      rationale: `Cohesive group of ${seeds.length} export(s) and ${exclusive.length} exclusive private helper(s) (~${estimatedLines} lines).${note}`,
    };
  }).sort((a, b) => b.estimatedLines - a.estimatedLines || a.suggestedTargetStem.localeCompare(b.suggestedTargetStem));

  const cohesiveClusters: readonly CohesiveCluster[] = rawClusters.map((item, idx) => ({ clusterId: `cluster-${idx + 1}`, ...item }));
  const closureCandidates = buildSliceClosureCandidates({
    exportedSeeds,
    byId,
    forward,
    reverse,
    mutableIds,
    cycles: input.cycles,
  });
  return {
    cohesiveClusters,
    sharedStateBottlenecks: detectBottlenecks(input.symbols, byId, reverse, helperOwners, groups),
    cycleBreakHints: buildCycleHints(input.cycles),
    closureCandidates,
  };
}
