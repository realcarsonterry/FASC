import type { ProjectRootPath } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ComputeModuleDependencyMapInput,
  ModuleDependencyCycle,
  ModuleDependencyEdge,
  ModuleDependencyMap,
  ModuleDependencyNode,
} from "./architectureAssessmentTypes.js";
import { findStronglyConnectedCycles } from "./tarjan.js";
import type { DependencyEdge } from "./types.js";

export type {
  ComputeModuleDependencyMapInput,
  ModuleDependencyCycle,
  ModuleDependencyEdge,
  ModuleDependencyMap,
  ModuleDependencyMapSummary,
  ModuleDependencyNode,
} from "./architectureAssessmentTypes.js";

export const DEFAULT_MODULE_ROLLUP_DEPTH = 2;
const MIN_MODULE_DEPTH = 1;
const MAX_MODULE_DEPTH = 6;
const ROOT_SENTINEL = "__root__" as WorkspacePath;

interface ModuleAcc {
  readonly moduleId: string;
  readonly projectRoot: ProjectRootPath;
  fileCount: number;
  effectiveLines: number;
  internalEdgeCount: number;
  readonly incomingModules: Set<string>;
  readonly outgoingModules: Set<string>;
}

interface EdgeAcc {
  readonly from: string;
  readonly to: string;
  runtimeEdgeCount: number;
  typeOnlyEdgeCount: number;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function clampDepth(depth: number | undefined): number {
  if (depth === undefined || !Number.isFinite(depth)) return DEFAULT_MODULE_ROLLUP_DEPTH;
  return Math.max(MIN_MODULE_DEPTH, Math.min(MAX_MODULE_DEPTH, Math.trunc(depth)));
}

function findMatchingProjectRoot(filePath: WorkspacePath, sortedProjectRoots: readonly ProjectRootPath[]): ProjectRootPath {
  for (const root of sortedProjectRoots) {
    if (root !== "." && filePath.startsWith(`${root}/`)) return root;
  }
  return ".";
}

function findMatchingSourceRoot(
  filePath: WorkspacePath,
  projectRoot: ProjectRootPath,
  sortedSourceRoots: readonly WorkspacePath[],
): WorkspacePath | null {
  for (const sr of sortedSourceRoots) {
    if (sr === projectRoot) continue;
    if (projectRoot !== "." && !sr.startsWith(`${projectRoot}/`)) continue;
    if (filePath.startsWith(`${sr}/`)) return sr;
  }
  return null;
}

function resolveModuleIdentity(
  filePath: WorkspacePath,
  sortedProjectRoots: readonly ProjectRootPath[],
  sortedSourceRoots: readonly WorkspacePath[],
  moduleDepth: number,
): { readonly moduleId: string; readonly projectRoot: ProjectRootPath } {
  const projectRoot = findMatchingProjectRoot(filePath, sortedProjectRoots);
  const matchedSourceRoot = findMatchingSourceRoot(filePath, projectRoot, sortedSourceRoots);
  let basePrefix: string;
  let remainder: string;

  if (matchedSourceRoot !== null) {
    basePrefix = matchedSourceRoot;
    remainder = filePath.slice(matchedSourceRoot.length + 1);
  } else {
    const relToProject = projectRoot === "." ? filePath : filePath.slice(projectRoot.length + 1);
    if (relToProject.startsWith("src/")) {
      basePrefix = projectRoot === "." ? "src" : `${projectRoot}/src`;
      remainder = relToProject.slice(4);
    } else {
      basePrefix = projectRoot === "." ? "" : projectRoot;
      remainder = relToProject;
    }
  }

  const lastSlash = remainder.lastIndexOf("/");
  const dirSegments = lastSlash > 0 ? remainder.slice(0, lastSlash).split("/") : [];
  const selected = dirSegments.slice(0, moduleDepth);
  const parts = basePrefix.length > 0 ? [basePrefix, ...selected] : selected;
  return { moduleId: parts.length > 0 ? parts.join("/") : ".", projectRoot };
}

function toTarjanPath(moduleId: string): WorkspacePath {
  return moduleId === "." ? ROOT_SENTINEL : (moduleId as WorkspacePath);
}

function fromTarjanPath(node: WorkspacePath): string {
  return node === ROOT_SENTINEL ? "." : node;
}

function detectModuleCycles(
  moduleIds: readonly string[],
  crossEdges: readonly ModuleDependencyEdge[],
): readonly ModuleDependencyCycle[] {
  const tarjanEdges: DependencyEdge[] = crossEdges.map((edge) => ({
    from: toTarjanPath(edge.from),
    to: toTarjanPath(edge.to),
    kind: edge.runtimeEdgeCount > 0 ? "runtime" : "type-only",
  }));
  return findStronglyConnectedCycles(moduleIds.map(toTarjanPath), tarjanEdges).map((cycle) => {
    const modules = cycle.files.map(fromTarjanPath).sort(compareStrings);
    const memberSet = new Set(modules);
    let runtimeEdgeCount = 0;
    let typeOnlyEdgeCount = 0;
    for (const edge of crossEdges) {
      if (memberSet.has(edge.from) && memberSet.has(edge.to)) {
        runtimeEdgeCount += edge.runtimeEdgeCount;
        typeOnlyEdgeCount += edge.typeOnlyEdgeCount;
      }
    }
    return {
      id: `mod-cycle:${modules[0] ?? "unknown"}#${modules.length}`,
      modules,
      edgeCount: runtimeEdgeCount + typeOnlyEdgeCount,
      runtimeEdgeCount,
      typeOnlyEdgeCount,
    };
  });
}

function resolveTargetModuleId(
  target: WorkspacePath,
  fileToModule: ReadonlyMap<WorkspacePath, string>,
  sortedProjectRoots: readonly ProjectRootPath[],
  sortedSourceRoots: readonly WorkspacePath[],
  moduleDepth: number,
  modulesById: ReadonlyMap<string, ModuleAcc>,
): string | undefined {
  const exact = fileToModule.get(target);
  if (exact !== undefined) return exact;
  if (modulesById.has(target)) return target;
  // Package-granularity edges (e.g. Go file -> package dir) carry a directory path as target.
  const syntheticFile = (target === "." ? "__pkg__.go" : `${target}/__pkg__.go`) as WorkspacePath;
  const resolved = resolveModuleIdentity(
    syntheticFile,
    sortedProjectRoots,
    sortedSourceRoots,
    moduleDepth,
  ).moduleId;
  return modulesById.has(resolved) ? resolved : undefined;
}

function aggregateModuleEdges(
  rawEdges: readonly DependencyEdge[],
  fileToModule: ReadonlyMap<WorkspacePath, string>,
  modulesById: ReadonlyMap<string, ModuleAcc>,
  sortedProjectRoots: readonly ProjectRootPath[],
  sortedSourceRoots: readonly WorkspacePath[],
  moduleDepth: number,
): { readonly edges: readonly ModuleDependencyEdge[]; readonly internalEdgeCount: number } {
  const edgeMap = new Map<string, EdgeAcc>();
  let internalEdgeCount = 0;
  for (const edge of rawEdges) {
    const fromMod = fileToModule.get(edge.from);
    const toMod = resolveTargetModuleId(
      edge.to,
      fileToModule,
      sortedProjectRoots,
      sortedSourceRoots,
      moduleDepth,
      modulesById,
    );
    if (fromMod === undefined || toMod === undefined) continue;
    if (fromMod === toMod) {
      const acc = modulesById.get(fromMod);
      if (acc !== undefined) acc.internalEdgeCount += 1;
      internalEdgeCount += 1;
      continue;
    }
    modulesById.get(fromMod)?.outgoingModules.add(toMod);
    modulesById.get(toMod)?.incomingModules.add(fromMod);
    const key = `${fromMod}\u0000${toMod}`;
    let edgeAcc = edgeMap.get(key);
    if (edgeAcc === undefined) {
      edgeAcc = { from: fromMod, to: toMod, runtimeEdgeCount: 0, typeOnlyEdgeCount: 0 };
      edgeMap.set(key, edgeAcc);
    }
    if (edge.kind === "runtime") edgeAcc.runtimeEdgeCount += 1;
    else edgeAcc.typeOnlyEdgeCount += 1;
  }
  const edges: ModuleDependencyEdge[] = [...edgeMap.values()]
    .map((e) => ({ from: e.from, to: e.to, edgeCount: e.runtimeEdgeCount + e.typeOnlyEdgeCount, runtimeEdgeCount: e.runtimeEdgeCount, typeOnlyEdgeCount: e.typeOnlyEdgeCount }))
    .sort((l, r) => compareStrings(l.from, r.from) || compareStrings(l.to, r.to));
  return { edges, internalEdgeCount };
}

export function computeModuleDependencyMap(input: ComputeModuleDependencyMapInput): ModuleDependencyMap {
  const moduleDepth = clampDepth(input.moduleDepth);
  const sortedProjectRoots = [...new Set(input.projectRoots ?? [])].sort((l, r) => r.length - l.length);
  const sortedSourceRoots = [...new Set(input.sourceRoots ?? [])].sort((l, r) => r.length - l.length);
  const modulesById = new Map<string, ModuleAcc>();
  const fileToModule = new Map<WorkspacePath, string>();
  const linesByFile = new Map<WorkspacePath, number>(input.files.map((f) => [f.path, f.effectiveLines]));
  for (const [filePath, effectiveLines] of linesByFile) {
    const { moduleId, projectRoot } = resolveModuleIdentity(filePath, sortedProjectRoots, sortedSourceRoots, moduleDepth);
    fileToModule.set(filePath, moduleId);
    let acc = modulesById.get(moduleId);
    if (acc === undefined) {
      acc = { moduleId, projectRoot, fileCount: 0, effectiveLines: 0, internalEdgeCount: 0, incomingModules: new Set(), outgoingModules: new Set() };
      modulesById.set(moduleId, acc);
    }
    acc.fileCount += 1;
    acc.effectiveLines += effectiveLines;
  }
  const { edges, internalEdgeCount } = aggregateModuleEdges(
    input.edges,
    fileToModule,
    modulesById,
    sortedProjectRoots,
    sortedSourceRoots,
    moduleDepth,
  );
  const sortedModuleIds = [...modulesById.keys()].sort(compareStrings);
  const cycles = detectModuleCycles(sortedModuleIds, edges);
  const cycleMembers = new Set<string>(cycles.flatMap((c) => c.modules));
  const modules: ModuleDependencyNode[] = sortedModuleIds.map((id) => {
    const acc = modulesById.get(id)!;
    const ca = acc.incomingModules.size;
    const ce = acc.outgoingModules.size;
    return {
      moduleId: acc.moduleId, projectRoot: acc.projectRoot, fileCount: acc.fileCount, effectiveLines: acc.effectiveLines,
      internalEdgeCount: acc.internalEdgeCount, afferentCoupling: ca, efferentCoupling: ce,
      instability: ca + ce === 0 ? 0 : round2(ce / (ca + ce)), inCycle: cycleMembers.has(id),
    };
  });
  const averageInstability = modules.length === 0 ? 0 : round2(modules.reduce((sum, m) => sum + m.instability, 0) / modules.length);
  return {
    moduleDepth, modules, edges, cycles,
    summary: { moduleCount: modules.length, crossModuleEdgeCount: edges.length, internalEdgeCount, moduleCycleCount: cycles.length, averageInstability },
  };
}
