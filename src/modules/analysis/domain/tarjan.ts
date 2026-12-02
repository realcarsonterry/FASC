import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { DependencyCycle, DependencyEdge } from "./types.js";

interface TarjanState {
  nextIndex: number;
  readonly indices: Map<WorkspacePath, number>;
  readonly lowlinks: Map<WorkspacePath, number>;
  readonly stack: WorkspacePath[];
  readonly onStack: Set<WorkspacePath>;
  readonly adjacency: ReadonlyMap<WorkspacePath, readonly WorkspacePath[]>;
  readonly components: WorkspacePath[][];
}

function buildSortedNodes(
  nodes: readonly WorkspacePath[],
  edges: readonly DependencyEdge[],
): readonly WorkspacePath[] {
  const unique = new Set<WorkspacePath>(nodes);
  for (const edge of edges) {
    unique.add(edge.from);
    unique.add(edge.to);
  }
  return [...unique].sort(compareWorkspacePaths);
}

function buildAdjacency(
  sortedNodes: readonly WorkspacePath[],
  edges: readonly DependencyEdge[],
): {
  readonly adjacency: ReadonlyMap<WorkspacePath, readonly WorkspacePath[]>;
  readonly selfLoops: ReadonlySet<WorkspacePath>;
} {
  const neighborSets = new Map<WorkspacePath, Set<WorkspacePath>>();
  const selfLoops = new Set<WorkspacePath>();

  for (const node of sortedNodes) {
    neighborSets.set(node, new Set<WorkspacePath>());
  }
  for (const edge of edges) {
    neighborSets.get(edge.from)?.add(edge.to);
    if (edge.from === edge.to) {
      selfLoops.add(edge.from);
    }
  }

  const adjacency = new Map<WorkspacePath, readonly WorkspacePath[]>();
  for (const [node, neighbors] of neighborSets) {
    adjacency.set(node, [...neighbors].sort(compareWorkspacePaths));
  }
  return { adjacency, selfLoops };
}

function popComponent(state: TarjanState, root: WorkspacePath): WorkspacePath[] {
  const component: WorkspacePath[] = [];
  while (state.stack.length > 0) {
    const member = state.stack.pop();
    if (member === undefined) {
      break;
    }
    state.onStack.delete(member);
    component.push(member);
    if (member === root) {
      break;
    }
  }
  component.sort(compareWorkspacePaths);
  return component;
}

function strongConnect(node: WorkspacePath, state: TarjanState): void {
  const currentIndex = state.nextIndex;
  state.nextIndex += 1;
  state.indices.set(node, currentIndex);
  state.lowlinks.set(node, currentIndex);
  state.stack.push(node);
  state.onStack.add(node);

  const neighbors = state.adjacency.get(node) ?? [];
  for (const neighbor of neighbors) {
    const neighborIndex = state.indices.get(neighbor);
    if (neighborIndex === undefined) {
      strongConnect(neighbor, state);
      const nodeLow = state.lowlinks.get(node) ?? currentIndex;
      const neighborLow = state.lowlinks.get(neighbor) ?? currentIndex;
      state.lowlinks.set(node, Math.min(nodeLow, neighborLow));
    } else if (state.onStack.has(neighbor)) {
      const nodeLow = state.lowlinks.get(node) ?? currentIndex;
      state.lowlinks.set(node, Math.min(nodeLow, neighborIndex));
    }
  }

  if (state.lowlinks.get(node) === currentIndex) {
    state.components.push(popComponent(state, node));
  }
}

function summarizeCycle(
  files: readonly WorkspacePath[],
  edges: readonly DependencyEdge[],
): DependencyCycle {
  const memberSet = new Set<WorkspacePath>(files);
  let runtimeEdgeCount = 0;
  let typeOnlyEdgeCount = 0;

  for (const edge of edges) {
    if (!memberSet.has(edge.from) || !memberSet.has(edge.to)) {
      continue;
    }
    if (edge.kind === "runtime") {
      runtimeEdgeCount += 1;
    } else {
      typeOnlyEdgeCount += 1;
    }
  }

  const firstFile = files[0];
  const id = `cycle:${firstFile ?? "unknown"}#${files.length}`;
  return {
    id,
    files,
    isSelfLoop: files.length === 1,
    edgeCount: runtimeEdgeCount + typeOnlyEdgeCount,
    runtimeEdgeCount,
    typeOnlyEdgeCount,
  };
}

function compareCycles(left: DependencyCycle, right: DependencyCycle): number {
  const leftFirst = left.files[0];
  const rightFirst = right.files[0];
  if (leftFirst !== undefined && rightFirst !== undefined) {
    const firstCmp = compareWorkspacePaths(leftFirst, rightFirst);
    if (firstCmp !== 0) {
      return firstCmp;
    }
  }
  return left.files.length - right.files.length;
}

export function findStronglyConnectedCycles(
  nodes: readonly WorkspacePath[],
  edges: readonly DependencyEdge[],
): readonly DependencyCycle[] {
  const sortedNodes = buildSortedNodes(nodes, edges);
  const { adjacency, selfLoops } = buildAdjacency(sortedNodes, edges);
  const state: TarjanState = {
    nextIndex: 0,
    indices: new Map<WorkspacePath, number>(),
    lowlinks: new Map<WorkspacePath, number>(),
    stack: [],
    onStack: new Set<WorkspacePath>(),
    adjacency,
    components: [],
  };

  for (const node of sortedNodes) {
    if (!state.indices.has(node)) {
      strongConnect(node, state);
    }
  }

  const cycles: DependencyCycle[] = [];
  for (const component of state.components) {
    const first = component[0];
    const isCycle = component.length > 1 || (first !== undefined && selfLoops.has(first));
    if (isCycle) {
      cycles.push(summarizeCycle(component, edges));
    }
  }

  cycles.sort(compareCycles);
  return cycles;
}
