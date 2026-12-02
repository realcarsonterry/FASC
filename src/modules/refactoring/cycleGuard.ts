import { SyntaxKind } from "ts-morph";
import type { SourceFile } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export interface DirectedEdge {
  readonly from: WorkspacePath;
  readonly to: WorkspacePath;
}

export interface CycleSimulationInput {
  readonly managedProject: ManagedTsProject;
  readonly addedEdges: readonly DirectedEdge[];
  readonly removedEdges: readonly DirectedEdge[];
}

function addEdge(graph: Map<WorkspacePath, Set<WorkspacePath>>, from: WorkspacePath, to: WorkspacePath): void {
  let neighbors = graph.get(from);
  if (neighbors === undefined) {
    neighbors = new Set<WorkspacePath>();
    graph.set(from, neighbors);
  }
  neighbors.add(to);
}

function collectSourceFileStaticTargets(
  managedProject: ManagedTsProject,
  sourceFile: SourceFile,
): readonly WorkspacePath[] {
  const targets = new Set<WorkspacePath>();
  for (const imp of sourceFile.getImportDeclarations()) {
    const resolved = imp.getModuleSpecifierSourceFile();
    const targetPath = resolved !== undefined ? managedProject.resolveWorkspacePath(resolved) : null;
    if (targetPath !== null) {
      targets.add(targetPath);
    }
  }
  for (const exp of sourceFile.getExportDeclarations()) {
    if (!exp.hasModuleSpecifier()) {
      continue;
    }
    const resolved = exp.getModuleSpecifierSourceFile();
    const targetPath = resolved !== undefined ? managedProject.resolveWorkspacePath(resolved) : null;
    if (targetPath !== null) {
      targets.add(targetPath);
    }
  }
  for (const impEq of sourceFile.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration)) {
    const resolved = impEq.getExternalModuleReferenceSourceFile();
    const targetPath = resolved !== undefined ? managedProject.resolveWorkspacePath(resolved) : null;
    if (targetPath !== null) {
      targets.add(targetPath);
    }
  }
  return [...targets];
}

function buildBaselineGraph(managedProject: ManagedTsProject): Map<WorkspacePath, Set<WorkspacePath>> {
  const graph = new Map<WorkspacePath, Set<WorkspacePath>>();
  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    if (!graph.has(workspacePath)) {
      graph.set(workspacePath, new Set<WorkspacePath>());
    }
    for (const target of collectSourceFileStaticTargets(managedProject, sourceFile)) {
      addEdge(graph, workspacePath, target);
    }
  }
  return graph;
}

function cloneGraph(
  source: ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>>,
): Map<WorkspacePath, Set<WorkspacePath>> {
  const copy = new Map<WorkspacePath, Set<WorkspacePath>>();
  for (const [node, neighbors] of source.entries()) {
    copy.set(node, new Set(neighbors));
  }
  return copy;
}

function findShortestPath(
  graph: ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>>,
  start: WorkspacePath,
  goal: WorkspacePath,
): readonly WorkspacePath[] | null {
  if (start === goal) {
    return [start];
  }
  const visited = new Set<WorkspacePath>([start]);
  const parent = new Map<WorkspacePath, WorkspacePath>();
  const queue: WorkspacePath[] = [start];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    const neighbors = graph.get(current);
    if (neighbors === undefined) {
      continue;
    }
    for (const next of neighbors) {
      if (visited.has(next)) {
        continue;
      }
      parent.set(next, current);
      if (next === goal) {
        const path: WorkspacePath[] = [goal];
        let cursor: WorkspacePath | undefined = current;
        while (cursor !== undefined) {
          path.push(cursor);
          cursor = parent.get(cursor);
        }
        return path.reverse();
      }
      visited.add(next);
      queue.push(next);
    }
  }
  return null;
}

export function detectIntroducedCycle(input: CycleSimulationInput): readonly WorkspacePath[] | null {
  const beforeGraph = buildBaselineGraph(input.managedProject);
  const afterGraph = cloneGraph(beforeGraph);

  for (const edge of input.removedEdges) {
    afterGraph.get(edge.from)?.delete(edge.to);
  }
  for (const edge of input.addedEdges) {
    if (!afterGraph.has(edge.to)) {
      afterGraph.set(edge.to, new Set<WorkspacePath>());
    }
    addEdge(afterGraph, edge.from, edge.to);
  }

  for (const edge of input.addedEdges) {
    if (edge.from === edge.to) {
      return [edge.from, edge.to];
    }
    const hadBeforeEdge = beforeGraph.get(edge.from)?.has(edge.to) === true;
    const wasMutuallyReachableBefore =
      hadBeforeEdge && findShortestPath(beforeGraph, edge.to, edge.from) !== null;
    if (wasMutuallyReachableBefore) {
      continue;
    }

    const returnPath = findShortestPath(afterGraph, edge.to, edge.from);
    if (returnPath !== null) {
      return [edge.from, ...returnPath];
    }
  }

  return null;
}
