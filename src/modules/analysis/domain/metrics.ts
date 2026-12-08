import type { GraphGranularity } from "../../../shared/languageId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { computePackageGranularityGraphReport } from "./packageGraphMetrics.js";
import { findStronglyConnectedCycles } from "./tarjan.js";
import { HOTSPOT_SCORE_FORMULA } from "./types.js";
import type {
  DependencyEdge,
  DependencyGraphReport,
  FileMetrics,
} from "./types.js";

export interface ComputeDependencyGraphInput {
  readonly graphGranularity?: GraphGranularity;
  readonly nodes: readonly WorkspacePath[];
  readonly edges: readonly DependencyEdge[];
  readonly effectiveLinesByFile: ReadonlyMap<WorkspacePath, number>;
  readonly packageIdByFile?: ReadonlyMap<WorkspacePath, string>;
}

interface LineScanState {
  inBlockComment: boolean;
}

function stripCommentsFromLine(line: string, state: LineScanState): string {
  let result = "";
  let index = 0;

  while (index < line.length) {
    const ch = line[index];
    const next = line[index + 1];

    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      break;
    }
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      index += 2;
      continue;
    }
    result += ch ?? "";
    index += 1;
  }

  return result;
}

export function countEffectiveLines(sourceText: string): number {
  const lines = sourceText.split(/\r?\n/);
  const state: LineScanState = { inBlockComment: false };
  let count = 0;

  for (const line of lines) {
    const codePortion = stripCommentsFromLine(line, state);
    if (codePortion.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

function compareEdges(left: DependencyEdge, right: DependencyEdge): number {
  const fromCmp = compareWorkspacePaths(left.from, right.from);
  if (fromCmp !== 0) {
    return fromCmp;
  }
  const toCmp = compareWorkspacePaths(left.to, right.to);
  if (toCmp !== 0) {
    return toCmp;
  }
  if (left.kind === right.kind) {
    return 0;
  }
  return left.kind === "runtime" ? -1 : 1;
}

function deduplicateEdges(edges: readonly DependencyEdge[]): readonly DependencyEdge[] {
  const seen = new Set<string>();
  const unique: DependencyEdge[] = [];

  for (const edge of edges) {
    const key = `${edge.from}\0${edge.to}\0${edge.kind}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(edge);
    }
  }

  unique.sort(compareEdges);
  return unique;
}

interface DegreeMaps {
  readonly fanIn: Map<WorkspacePath, Set<WorkspacePath>>;
  readonly fanOut: Map<WorkspacePath, Set<WorkspacePath>>;
  readonly runtimeFanIn: Map<WorkspacePath, Set<WorkspacePath>>;
  readonly runtimeFanOut: Map<WorkspacePath, Set<WorkspacePath>>;
}

function buildDegreeMaps(
  nodes: readonly WorkspacePath[],
  edges: readonly DependencyEdge[],
): DegreeMaps {
  const fanIn = new Map<WorkspacePath, Set<WorkspacePath>>();
  const fanOut = new Map<WorkspacePath, Set<WorkspacePath>>();
  const runtimeFanIn = new Map<WorkspacePath, Set<WorkspacePath>>();
  const runtimeFanOut = new Map<WorkspacePath, Set<WorkspacePath>>();

  for (const node of nodes) {
    fanIn.set(node, new Set<WorkspacePath>());
    fanOut.set(node, new Set<WorkspacePath>());
    runtimeFanIn.set(node, new Set<WorkspacePath>());
    runtimeFanOut.set(node, new Set<WorkspacePath>());
  }

  for (const edge of edges) {
    fanOut.get(edge.from)?.add(edge.to);
    fanIn.get(edge.to)?.add(edge.from);
    if (edge.kind === "runtime") {
      runtimeFanOut.get(edge.from)?.add(edge.to);
      runtimeFanIn.get(edge.to)?.add(edge.from);
    }
  }

  return { fanIn, fanOut, runtimeFanIn, runtimeFanOut };
}

export function calculateHotspotScore(
  effectiveLines: number,
  fanIn: number,
  fanOut: number,
  inCycle: boolean,
): number {
  const rawScore = effectiveLines * 0.1 + fanIn * 3 + fanOut * 2 + (inCycle ? 10 : 0);
  return Math.round((rawScore + Number.EPSILON) * 100) / 100;
}

function compareHotspots(left: FileMetrics, right: FileMetrics): number {
  if (right.hotspotScore !== left.hotspotScore) {
    return right.hotspotScore - left.hotspotScore;
  }
  return compareWorkspacePaths(left.path, right.path);
}

export function computeDependencyGraphReport(
  input: ComputeDependencyGraphInput,
): DependencyGraphReport {
  const uniqueNodeSet = new Set<WorkspacePath>(input.nodes);
  for (const edge of input.edges) {
    uniqueNodeSet.add(edge.from);
    uniqueNodeSet.add(edge.to);
  }
  const sortedNodes = [...uniqueNodeSet].sort(compareWorkspacePaths);
  const uniqueEdges = deduplicateEdges(input.edges);
  if (input.graphGranularity === "package") {
    return computePackageGranularityGraphReport({
      sortedNodes,
      edges: uniqueEdges,
      effectiveLinesByFile: input.effectiveLinesByFile,
      ...(input.packageIdByFile !== undefined ? { packageIdByFile: input.packageIdByFile } : {}),
      calculateScore: calculateHotspotScore,
    });
  }
  const cycles = findStronglyConnectedCycles(sortedNodes, uniqueEdges);

  const cycleMembers = new Set<WorkspacePath>();
  for (const cycle of cycles) {
    for (const file of cycle.files) {
      cycleMembers.add(file);
    }
  }

  const degrees = buildDegreeMaps(sortedNodes, uniqueEdges);
  const files: FileMetrics[] = sortedNodes.map((filePath) => {
    const fanIn = degrees.fanIn.get(filePath)?.size ?? 0;
    const fanOut = degrees.fanOut.get(filePath)?.size ?? 0;
    const runtimeFanIn = degrees.runtimeFanIn.get(filePath)?.size ?? 0;
    const runtimeFanOut = degrees.runtimeFanOut.get(filePath)?.size ?? 0;
    const effectiveLines = input.effectiveLinesByFile.get(filePath) ?? 0;
    const inCycle = cycleMembers.has(filePath);
    return {
      path: filePath,
      fanIn,
      fanOut,
      runtimeFanIn,
      runtimeFanOut,
      effectiveLines,
      inCycle,
      hotspotScore: calculateHotspotScore(effectiveLines, fanIn, fanOut, inCycle),
    };
  });

  const hotspots = [...files].sort(compareHotspots);
  const runtimeEdgeCount = uniqueEdges.filter((edge) => edge.kind === "runtime").length;

  return {
    graphGranularity: input.graphGranularity ?? "file",
    hotspotFormula: HOTSPOT_SCORE_FORMULA,
    summary: {
      fileCount: sortedNodes.length,
      edgeCount: uniqueEdges.length,
      runtimeEdgeCount,
      typeOnlyEdgeCount: uniqueEdges.length - runtimeEdgeCount,
      cycleCount: cycles.length,
      filesInCyclesCount: cycleMembers.size,
    },
    edges: uniqueEdges,
    cycles,
    files,
    hotspots,
  };
}
