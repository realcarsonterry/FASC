import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import type {
  PythonFileIndex,
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";
import type { PythonMovedFunctionDeps } from "./pythonMoveDependencies.js";

const FALLBACK_HINT = "(use verified_patch instead)";

function collectFileProjectedEdges(params: {
  readonly fileIndex: PythonFileIndex;
  readonly target: PythonTopLevelDecl;
  readonly targetFile: WorkspacePath;
  readonly deps: PythonMovedFunctionDeps;
  readonly updatedConsumerFiles: ReadonlySet<WorkspacePath>;
  readonly edges: Set<WorkspacePath>;
}): void {
  const { fileIndex, target, targetFile, deps, updatedConsumerFiles, edges } = params;
  const from = fileIndex.file.workspacePath;
  for (const imp of fileIndex.imports) {
    if (!imp.isTopLevel || imp.isTypeChecking || imp.targetFile === null) continue;
    if (from === target.file && imp.localName !== null && deps.removableSourceImportLocals.has(imp.localName)) {
      continue;
    }
    const isMovedConsumerImport =
      updatedConsumerFiles.has(from) &&
      imp.kind === "from_symbol" &&
      imp.targetFile === target.file &&
      imp.origName === target.shortName;
    edges.add(isMovedConsumerImport ? targetFile : imp.targetFile);
  }
}

function buildProjectedDependencyGraph(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly target: PythonTopLevelDecl;
  readonly targetFile: WorkspacePath;
  readonly deps: PythonMovedFunctionDeps;
  readonly effectivePreserveReExport: boolean;
  readonly updatedConsumerFiles: ReadonlySet<WorkspacePath>;
}): ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>> {
  const { projectIndex, target, targetFile, deps, effectivePreserveReExport, updatedConsumerFiles } = params;
  const graph = new Map<WorkspacePath, Set<WorkspacePath>>();
  const ensure = (p: WorkspacePath): Set<WorkspacePath> => {
    let set = graph.get(p);
    if (set === undefined) {
      set = new Set<WorkspacePath>();
      graph.set(p, set);
    }
    return set;
  };

  for (const fileIndex of projectIndex.fileIndexByPath.values()) {
    collectFileProjectedEdges({
      fileIndex,
      target,
      targetFile,
      deps,
      updatedConsumerFiles,
      edges: ensure(fileIndex.file.workspacePath),
    });
  }

  if (effectivePreserveReExport || deps.sourceStillReferencesSymbol) {
    ensure(target.file).add(targetFile);
  }
  const targetEdges = ensure(targetFile);
  for (const imp of deps.requiredSourceImports) {
    if (!imp.isTypeChecking && imp.targetFile !== null) targetEdges.add(imp.targetFile);
  }
  if (deps.requiredSourceExports.length > 0) {
    targetEdges.add(target.file);
  }
  return graph;
}

function findCyclePathFrom(
  graph: ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>>,
  start: WorkspacePath,
): readonly string[] | null {
  const visited = new Set<WorkspacePath>();
  const stack: WorkspacePath[] = [start];

  const dfs = (current: WorkspacePath): readonly string[] | null => {
    for (const next of graph.get(current) ?? []) {
      if (next === start) return [...stack, start];
      if (visited.has(next)) continue;
      visited.add(next);
      stack.push(next);
      const found = dfs(next);
      if (found !== null) return found;
      stack.pop();
    }
    return null;
  };
  return dfs(start);
}

export function checkPythonMoveCycleIntroduced(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly target: PythonTopLevelDecl;
  readonly targetFile: WorkspacePath;
  readonly deps: PythonMovedFunctionDeps;
  readonly effectivePreserveReExport: boolean;
  readonly updatedConsumerFiles: ReadonlySet<WorkspacePath>;
}): RefactoringError | null {
  const { target, targetFile } = params;
  const projectedGraph = buildProjectedDependencyGraph(params);
  const cycle = findCyclePathFrom(projectedGraph, targetFile) ?? findCyclePathFrom(projectedGraph, target.file);
  if (cycle === null) return null;
  return {
    code: "CYCLE_INTRODUCED",
    message: `Moving '${target.shortName}' from '${target.file}' to '${targetFile}' would introduce a circular Python import (${cycle.join(" -> ")}) ${FALLBACK_HINT}.`,
    evidence: { symbolId: target.symbolId, file: targetFile, dependencyChain: cycle },
  };
}
