import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { findStronglyConnectedCycles } from "./tarjan.js";
import { HOTSPOT_SCORE_FORMULA } from "./types.js";
import type {
  DependencyCycle,
  DependencyEdge,
  DependencyGraphReport,
  FileMetrics,
} from "./types.js";

const ROOT_PKG_SENTINEL = "__root_pkg__" as WorkspacePath;

export interface PackageGranularityGraphInput {
  readonly sortedNodes: readonly WorkspacePath[];
  readonly edges: readonly DependencyEdge[];
  readonly effectiveLinesByFile: ReadonlyMap<WorkspacePath, number>;
  readonly packageIdByFile?: ReadonlyMap<WorkspacePath, string>;
  readonly calculateScore: (
    effectiveLines: number,
    fanIn: number,
    fanOut: number,
    inCycle: boolean,
  ) => number;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function deriveDefaultPackageId(filePath: WorkspacePath): string {
  const slashIdx = filePath.lastIndexOf("/");
  return slashIdx > 0 ? filePath.slice(0, slashIdx) : ".";
}

function resolvePackageId(
  filePath: WorkspacePath,
  packageIdByFile: ReadonlyMap<WorkspacePath, string> | undefined,
): string {
  return packageIdByFile?.get(filePath) ?? deriveDefaultPackageId(filePath);
}

function toTarjanNode(pkgId: string): WorkspacePath {
  return pkgId === "." ? ROOT_PKG_SENTINEL : (pkgId as WorkspacePath);
}

function fromTarjanNode(node: WorkspacePath): string {
  return node === ROOT_PKG_SENTINEL ? "." : node;
}

function liftToPackageEdges(
  edges: readonly DependencyEdge[],
  fileToPkg: ReadonlyMap<WorkspacePath, string>,
): {
  readonly representativeEdges: readonly DependencyEdge[];
  readonly packageEdges: readonly DependencyEdge[];
} {
  const seen = new Map<string, { readonly rep: DependencyEdge; readonly pkgEdge: DependencyEdge }>();

  for (const edge of edges) {
    const fromPkg = fileToPkg.get(edge.from) ?? deriveDefaultPackageId(edge.from);
    const toPkg = fileToPkg.get(edge.to) ?? deriveDefaultPackageId(edge.to);
    if (fromPkg === toPkg) {
      continue;
    }
    const key = `${fromPkg}\0${toPkg}\0${edge.kind}`;
    if (!seen.has(key)) {
      seen.set(key, {
        rep: edge,
        pkgEdge: { from: toTarjanNode(fromPkg), to: toTarjanNode(toPkg), kind: edge.kind },
      });
    }
  }

  const ordered = [...seen.values()].sort(
    (left, right) =>
      compareWorkspacePaths(left.rep.from, right.rep.from) ||
      compareWorkspacePaths(left.rep.to, right.rep.to) ||
      (left.rep.kind === right.rep.kind ? 0 : left.rep.kind === "runtime" ? -1 : 1),
  );
  return {
    representativeEdges: ordered.map((item) => item.rep),
    packageEdges: ordered.map((item) => item.pkgEdge),
  };
}

function buildPackageDegreeMaps(
  pkgNodes: readonly WorkspacePath[],
  packageEdges: readonly DependencyEdge[],
): {
  readonly fanIn: ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>>;
  readonly fanOut: ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>>;
  readonly runtimeFanIn: ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>>;
  readonly runtimeFanOut: ReadonlyMap<WorkspacePath, ReadonlySet<WorkspacePath>>;
} {
  const fanIn = new Map<WorkspacePath, Set<WorkspacePath>>();
  const fanOut = new Map<WorkspacePath, Set<WorkspacePath>>();
  const runtimeFanIn = new Map<WorkspacePath, Set<WorkspacePath>>();
  const runtimeFanOut = new Map<WorkspacePath, Set<WorkspacePath>>();

  for (const node of pkgNodes) {
    fanIn.set(node, new Set());
    fanOut.set(node, new Set());
    runtimeFanIn.set(node, new Set());
    runtimeFanOut.set(node, new Set());
  }
  for (const edge of packageEdges) {
    fanOut.get(edge.from)?.add(edge.to);
    fanIn.get(edge.to)?.add(edge.from);
    if (edge.kind === "runtime") {
      runtimeFanOut.get(edge.from)?.add(edge.to);
      runtimeFanIn.get(edge.to)?.add(edge.from);
    }
  }
  return { fanIn, fanOut, runtimeFanIn, runtimeFanOut };
}

function expandPackageCycles(
  rawPkgCycles: readonly DependencyCycle[],
  filesByPkg: ReadonlyMap<string, readonly WorkspacePath[]>,
): { readonly cycles: readonly DependencyCycle[]; readonly cyclicPkgSet: ReadonlySet<string> } {
  const cyclicPkgSet = new Set<string>();
  const cycles: DependencyCycle[] = rawPkgCycles.map((cycle) => {
    const packages = cycle.files.map(fromTarjanNode).sort(compareStrings);
    const memberFiles: WorkspacePath[] = [];
    for (const pkg of packages) {
      cyclicPkgSet.add(pkg);
      memberFiles.push(...(filesByPkg.get(pkg) ?? []));
    }
    memberFiles.sort(compareWorkspacePaths);
    return {
      id: `cycle:pkg:${packages[0] ?? "unknown"}#${packages.length}`,
      files: memberFiles,
      packages,
      isSelfLoop: false,
      edgeCount: cycle.edgeCount,
      runtimeEdgeCount: cycle.runtimeEdgeCount,
      typeOnlyEdgeCount: cycle.typeOnlyEdgeCount,
    };
  });
  return { cycles, cyclicPkgSet };
}

export function computePackageGranularityGraphReport(
  input: PackageGranularityGraphInput,
): DependencyGraphReport {
  const fileToPkg = new Map<WorkspacePath, string>();
  const filesByPkg = new Map<string, WorkspacePath[]>();
  for (const filePath of input.sortedNodes) {
    const pkgId = resolvePackageId(filePath, input.packageIdByFile);
    fileToPkg.set(filePath, pkgId);
    const list = filesByPkg.get(pkgId);
    if (list !== undefined) list.push(filePath);
    else filesByPkg.set(pkgId, [filePath]);
  }

  const pkgNodes = [...filesByPkg.keys()].sort(compareStrings).map(toTarjanNode);
  const { representativeEdges, packageEdges } = liftToPackageEdges(input.edges, fileToPkg);
  const { cycles, cyclicPkgSet } = expandPackageCycles(
    findStronglyConnectedCycles(pkgNodes, packageEdges),
    filesByPkg,
  );
  const degrees = buildPackageDegreeMaps(pkgNodes, packageEdges);
  let filesInCyclesCount = 0;

  const files: FileMetrics[] = input.sortedNodes.map((filePath) => {
    const pkgId = fileToPkg.get(filePath) ?? deriveDefaultPackageId(filePath);
    const pkgNode = toTarjanNode(pkgId);
    const fanIn = degrees.fanIn.get(pkgNode)?.size ?? 0;
    const fanOut = degrees.fanOut.get(pkgNode)?.size ?? 0;
    const runtimeFanIn = degrees.runtimeFanIn.get(pkgNode)?.size ?? 0;
    const runtimeFanOut = degrees.runtimeFanOut.get(pkgNode)?.size ?? 0;
    const effectiveLines = input.effectiveLinesByFile.get(filePath) ?? 0;
    const inCycle = cyclicPkgSet.has(pkgId);
    if (inCycle) filesInCyclesCount += 1;
    return {
      path: filePath,
      fanIn,
      fanOut,
      runtimeFanIn,
      runtimeFanOut,
      effectiveLines,
      inCycle,
      hotspotScore: input.calculateScore(effectiveLines, fanIn, fanOut, inCycle),
    };
  });

  const hotspots = [...files].sort((left, right) =>
    right.hotspotScore !== left.hotspotScore
      ? right.hotspotScore - left.hotspotScore
      : compareWorkspacePaths(left.path, right.path),
  );
  const runtimeEdgeCount = representativeEdges.filter((edge) => edge.kind === "runtime").length;

  return {
    graphGranularity: "package",
    hotspotFormula: HOTSPOT_SCORE_FORMULA,
    summary: {
      fileCount: input.sortedNodes.length,
      edgeCount: representativeEdges.length,
      runtimeEdgeCount,
      typeOnlyEdgeCount: representativeEdges.length - runtimeEdgeCount,
      cycleCount: cycles.length,
      filesInCyclesCount,
    },
    edges: representativeEdges,
    cycles,
    files,
    hotspots,
  };
}
