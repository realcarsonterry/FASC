import type { GraphView, RawPackageDependencyFact } from "../../../languages/contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { findStronglyConnectedCycles } from "./tarjan.js";
import { HOTSPOT_SCORE_FORMULA } from "./types.js";
import type {
  DependencyCycle,
  DependencyEdge,
  DependencyGraphReport,
  FileMetrics,
  FileToPackageDependencyEdge,
  PackageDependencyEdge,
  SelfLoopEvidence,
} from "./types.js";

const ROOT_PKG_SENTINEL = "__root_pkg__" as WorkspacePath;

export interface PackageGranularityGraphInput {
  readonly sortedNodes: readonly WorkspacePath[];
  readonly edges: readonly DependencyEdge[];
  readonly packageDependencies?: readonly RawPackageDependencyFact[];
  readonly view?: GraphView;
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

function liftFromFileEdges(
  edges: readonly DependencyEdge[],
  fileToPkg: ReadonlyMap<WorkspacePath, string>,
): {
  readonly representativeEdges: readonly DependencyEdge[];
  readonly packageTarjanEdges: readonly DependencyEdge[];
} {
  const seen = new Map<string, { readonly rep: DependencyEdge; readonly pkgEdge: DependencyEdge }>();

  for (const edge of edges) {
    const fromPkg = fileToPkg.get(edge.from) ?? deriveDefaultPackageId(edge.from);
    const toPkg = fileToPkg.get(edge.to) ?? deriveDefaultPackageId(edge.to);
    if (fromPkg === toPkg) continue;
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
    packageTarjanEdges: ordered.map((item) => item.pkgEdge),
  };
}

interface FirstClassPackageProjection {
  readonly reportEdges: readonly DependencyEdge[];
  readonly packageTarjanEdges: readonly DependencyEdge[];
  readonly packageEdges: readonly PackageDependencyEdge[];
  readonly fileToPackageEdges: readonly FileToPackageDependencyEdge[];
}

function buildFirstClassPackageProjection(
  packageDependencies: readonly RawPackageDependencyFact[],
  view: GraphView | undefined,
): FirstClassPackageProjection {
  const byPkgPair = new Map<
    string,
    { readonly fromPackage: string; readonly toPackage: string; readonly sourceFiles: Set<WorkspacePath>; edgeCount: number }
  >();
  const fileToPackageEdges: FileToPackageDependencyEdge[] = [];

  for (const dep of packageDependencies) {
    if (dep.fromPackage === dep.toPackage) continue;
    fileToPackageEdges.push({
      sourceFile: dep.sourceFile,
      fromPackage: dep.fromPackage,
      toPackage: dep.toPackage,
      ...(dep.detail !== undefined ? { detail: dep.detail } : {}),
    });
    const key = `${dep.fromPackage}\0${dep.toPackage}`;
    const existing = byPkgPair.get(key);
    if (existing !== undefined) {
      existing.sourceFiles.add(dep.sourceFile);
      existing.edgeCount += 1;
    } else {
      byPkgPair.set(key, {
        fromPackage: dep.fromPackage,
        toPackage: dep.toPackage,
        sourceFiles: new Set([dep.sourceFile]),
        edgeCount: 1,
      });
    }
  }

  const packageEdges: PackageDependencyEdge[] = [...byPkgPair.values()]
    .map((entry) => ({
      fromPackage: entry.fromPackage,
      toPackage: entry.toPackage,
      sourceFiles: [...entry.sourceFiles].sort(compareWorkspacePaths),
      edgeCount: entry.edgeCount,
    }))
    .sort((l, r) => compareStrings(l.fromPackage, r.fromPackage) || compareStrings(l.toPackage, r.toPackage));

  const packageTarjanEdges: DependencyEdge[] = packageEdges.map((edge) => ({
    from: toTarjanNode(edge.fromPackage),
    to: toTarjanNode(edge.toPackage),
    kind: "runtime",
  }));

  const reportEdges = buildPackageViewReportEdges(packageEdges, fileToPackageEdges, view);
  return { reportEdges, packageTarjanEdges, packageEdges, fileToPackageEdges };
}

function buildPackageViewReportEdges(
  packageEdges: readonly PackageDependencyEdge[],
  fileToPackageEdges: readonly FileToPackageDependencyEdge[],
  view: GraphView | undefined,
): readonly DependencyEdge[] {
  if (view === "packages") {
    return packageEdges.map((edge) => ({
      from: edge.fromPackage as WorkspacePath,
      to: edge.toPackage as WorkspacePath,
      kind: "runtime",
    }));
  }
  if (view === "facts") {
    return fileToPackageEdges.map((edge) => ({
      from: edge.sourceFile,
      to: edge.toPackage as WorkspacePath,
      kind: "runtime",
      ...(edge.detail !== undefined ? { detail: edge.detail } : {}),
    }));
  }
  const seen = new Set<string>();
  const deduped: DependencyEdge[] = [];
  for (const edge of fileToPackageEdges) {
    const key = `${edge.sourceFile}\0${edge.toPackage}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      from: edge.sourceFile,
      to: edge.toPackage as WorkspacePath,
      kind: "runtime",
    });
  }
  deduped.sort((l, r) => compareWorkspacePaths(l.from, r.from) || compareWorkspacePaths(l.to, r.to));
  return deduped;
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

function buildPackageFileMetrics(
  input: PackageGranularityGraphInput,
  fileToPkg: ReadonlyMap<WorkspacePath, string>,
  degrees: ReturnType<typeof buildPackageDegreeMaps>,
  cyclicPkgSet: ReadonlySet<string>,
): { readonly files: readonly FileMetrics[]; readonly filesInCyclesCount: number } {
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
  return { files, filesInCyclesCount };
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
  const firstClass =
    input.packageDependencies !== undefined
      ? buildFirstClassPackageProjection(input.packageDependencies, input.view)
      : null;
  const legacy = firstClass === null ? liftFromFileEdges(input.edges, fileToPkg) : null;
  const reportEdges = firstClass !== null ? firstClass.reportEdges : (legacy?.representativeEdges ?? []);
  const packageTarjanEdges =
    firstClass !== null ? firstClass.packageTarjanEdges : (legacy?.packageTarjanEdges ?? []);

  const { cycles, cyclicPkgSet } = expandPackageCycles(
    findStronglyConnectedCycles(pkgNodes, packageTarjanEdges),
    filesByPkg,
  );
  const degrees = buildPackageDegreeMaps(pkgNodes, packageTarjanEdges);
  const { files, filesInCyclesCount } = buildPackageFileMetrics(input, fileToPkg, degrees, cyclicPkgSet);
  const hotspots = [...files].sort((left, right) =>
    right.hotspotScore !== left.hotspotScore
      ? right.hotspotScore - left.hotspotScore
      : compareWorkspacePaths(left.path, right.path),
  );
  const runtimeEdgeCount = reportEdges.filter((edge) => edge.kind === "runtime").length;
  const selfLoops: readonly SelfLoopEvidence[] = [];

  return {
    graphGranularity: "package",
    ...(input.view !== undefined ? { view: input.view } : {}),
    hotspotFormula: HOTSPOT_SCORE_FORMULA,
    summary: {
      fileCount: input.sortedNodes.length,
      edgeCount: reportEdges.length,
      runtimeEdgeCount,
      typeOnlyEdgeCount: reportEdges.length - runtimeEdgeCount,
      cycleCount: cycles.length,
      filesInCyclesCount,
    },
    edges: reportEdges,
    cycles,
    ...(input.view !== undefined ? { selfLoops } : {}),
    ...(input.view !== undefined && firstClass !== null
      ? {
          packageEdges: firstClass.packageEdges,
          fileToPackageEdges: firstClass.fileToPackageEdges,
          fileLevelImpactIncomplete: true,
        }
      : {}),
    files,
    hotspots,
  };
}
