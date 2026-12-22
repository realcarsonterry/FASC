import { compareSymbolIds } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import type {
  SliceClosureCandidate,
  SliceClosureRiskSignal,
  SliceCycleContext,
  SliceSymbolEvidenceLocation,
  SliceSymbolNode,
} from "./refactorSliceTypes.js";

const LARGE_CLOSURE_THRESHOLD = 5;

export interface ClosureCandidateBuilderContext {
  readonly exportedSeeds: readonly SliceSymbolNode[];
  readonly byId: ReadonlyMap<SymbolId, SliceSymbolNode>;
  readonly forward: ReadonlyMap<SymbolId, ReadonlySet<SymbolId>>;
  readonly reverse: ReadonlyMap<SymbolId, ReadonlySet<SymbolId>>;
  readonly mutableIds: ReadonlySet<SymbolId>;
  readonly cycles: readonly SliceCycleContext[];
}

function collectPrivateReachable(
  startId: SymbolId,
  byId: ReadonlyMap<SymbolId, SliceSymbolNode>,
  forward: ReadonlyMap<SymbolId, ReadonlySet<SymbolId>>,
): { readonly privates: readonly SymbolId[]; readonly mutables: readonly SymbolId[] } {
  const visited = new Set<SymbolId>([startId]);
  const privates: SymbolId[] = [];
  const mutables: SymbolId[] = [];
  const queue: SymbolId[] = [startId];
  while (queue.length > 0) {
    const curr = queue.shift();
    if (curr === undefined) continue;
    for (const next of forward.get(curr) ?? []) {
      if (visited.has(next)) continue;
      visited.add(next);
      const node = byId.get(next);
      if (node === undefined) continue;
      if (node.hasMutableModuleState) {
        mutables.push(next);
        continue;
      }
      if (!node.isExported) {
        privates.push(next);
        queue.push(next);
      }
    }
  }
  return {
    privates: privates.sort(compareSymbolIds),
    mutables: mutables.sort(compareSymbolIds),
  };
}

function namesOf(
  ids: readonly SymbolId[],
  byId: ReadonlyMap<SymbolId, SliceSymbolNode>,
): readonly string[] {
  return ids
    .map((id) => byId.get(id)?.name)
    .filter((n): n is string => n !== undefined);
}

function buildEvidenceLocations(
  ids: readonly SymbolId[],
  byId: ReadonlyMap<SymbolId, SliceSymbolNode>,
): readonly SliceSymbolEvidenceLocation[] {
  const locs: SliceSymbolEvidenceLocation[] = [];
  for (const id of ids) {
    const node = byId.get(id);
    if (node !== undefined) {
      locs.push({
        symbolId: node.symbolId,
        name: node.name,
        position: node.position,
      });
    }
  }
  return locs;
}

function findCycleIdsForSymbol(
  symbolName: string,
  cycles: readonly SliceCycleContext[],
): readonly string[] {
  const ids: string[] = [];
  for (const cycle of cycles) {
    const mentioned = cycle.symbolEdges.some((edge) =>
      edge.importedSymbols.includes(symbolName),
    );
    if (mentioned || cycle.symbolEdges.length === 0) {
      ids.push(cycle.cycleId);
    }
  }
  return [...new Set(ids)].sort();
}

function computeRiskSignals(params: {
  readonly sharedCount: number;
  readonly mutableCount: number;
  readonly hasSideEffect: boolean;
  readonly cycleCount: number;
  readonly exclusiveCount: number;
}): readonly SliceClosureRiskSignal[] {
  const signals: SliceClosureRiskSignal[] = [];
  if (params.sharedCount > 0) signals.push("shared_private_dependency");
  if (params.mutableCount > 0) signals.push("mutable_module_state");
  if (params.hasSideEffect) signals.push("top_level_side_effect");
  if (params.cycleCount > 0) signals.push("participates_in_cycle");
  if (params.exclusiveCount > LARGE_CLOSURE_THRESHOLD) signals.push("large_closure");
  return signals;
}

export function buildSliceClosureCandidates(
  ctx: ClosureCandidateBuilderContext,
): readonly SliceClosureCandidate[] {
  const reachableBySeed = new Map<
    SymbolId,
    { readonly privates: readonly SymbolId[]; readonly mutables: readonly SymbolId[] }
  >();
  const ownerSeedsByPrivate = new Map<SymbolId, Set<SymbolId>>();

  for (const seed of ctx.exportedSeeds) {
    const reached = collectPrivateReachable(seed.symbolId, ctx.byId, ctx.forward);
    reachableBySeed.set(seed.symbolId, reached);
    for (const privId of reached.privates) {
      const owners = ownerSeedsByPrivate.get(privId) ?? new Set<SymbolId>();
      owners.add(seed.symbolId);
      ownerSeedsByPrivate.set(privId, owners);
    }
  }

  return ctx.exportedSeeds.map((seed): SliceClosureCandidate => {
    const reached = reachableBySeed.get(seed.symbolId) ?? { privates: [], mutables: [] };
    const exclusive = reached.privates.filter(
      (id) => (ownerSeedsByPrivate.get(id)?.size ?? 0) === 1,
    );
    const shared = reached.privates.filter(
      (id) => (ownerSeedsByPrivate.get(id)?.size ?? 0) > 1,
    );
    const referrers = [...(ctx.reverse.get(seed.symbolId) ?? [])].sort(compareSymbolIds);
    const cycleIds = findCycleIdsForSymbol(seed.name, ctx.cycles);
    const estimatedLinesExtracted =
      seed.effectiveLines +
      exclusive.reduce((sum, id) => sum + (ctx.byId.get(id)?.effectiveLines ?? 0), 0);
    const hasSideEffect =
      seed.hasTopLevelSideEffect ||
      exclusive.some((id) => ctx.byId.get(id)?.hasTopLevelSideEffect === true);
    const evidenceIds = [seed.symbolId, ...exclusive, ...shared, ...reached.mutables];
    return {
      symbolId: seed.symbolId,
      name: seed.name,
      kind: seed.kind,
      position: seed.position,
      effectiveLines: seed.effectiveLines,
      maxComplexity: seed.maxComplexity,
      internalReferrerIds: referrers,
      internalReferrerNames: namesOf(referrers, ctx.byId),
      exclusivePrivateClosure: exclusive,
      exclusivePrivateClosureNames: namesOf(exclusive, ctx.byId),
      sharedPrivateDependencies: shared,
      sharedPrivateDependencyNames: namesOf(shared, ctx.byId),
      mutableStateDependencies: reached.mutables,
      mutableStateDependencyNames: namesOf(reached.mutables, ctx.byId),
      cycleIds,
      estimatedLinesExtracted,
      riskSignals: computeRiskSignals({
        sharedCount: shared.length,
        mutableCount: reached.mutables.length,
        hasSideEffect,
        cycleCount: cycleIds.length,
        exclusiveCount: exclusive.length,
      }),
      evidenceLocations: buildEvidenceLocations(evidenceIds, ctx.byId),
    };
  });
}
