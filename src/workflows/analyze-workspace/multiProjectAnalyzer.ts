import type { GraphView, ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import {
  ANALYSIS_LIMITATIONS,
  HOTSPOT_SCORE_FORMULA,
  projectDependencyGraphView,
  projectUnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  DependencyCycle,
  DependencyEdge,
  DependencyGraphReport,
  FileMetrics,
  FileToPackageDependencyEdge,
  PackageDependencyEdge,
  ResidualUnknown,
  SelfLoopEvidence,
  UnknownCategory,
  UnknownScanReport,
  UnknownSeverity,
  UnknownsProjectionOptions,
} from "../../modules/analysis/public.js";
import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { WorkspaceDescriptor, WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  buildProjectSnapshotCacheKey,
  readCachedProjectSnapshotSafely,
  writeCachedProjectSnapshotSafely,
} from "../shared/analysisSnapshotCachePort.js";
import type { CachedProjectAnalysisSnapshot } from "../shared/analysisSnapshotCachePort.js";
import type { AnalysisSessionPort, AnalyzeWorkspacePorts } from "./ports.js";
import type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspaceReport,
  ProjectUnitAnalysisEntry,
  WorkflowError,
  WorkflowErrorCode,
  WorkspaceAnalysisSummary,
} from "./types.js";

const EMPTY_CONTRACTS: ContractDiscoveryReport = {
  assets: [],
  impactLinks: [],
  unknowns: [],
  limitations: [],
};

async function runInManagedSession<T>(
  session: AnalysisSessionPort,
  work: (active: AnalysisSessionPort) => Promise<T>,
): Promise<T> {
  let primaryFailed = false;
  try {
    return await work(session);
  } catch (error: unknown) {
    primaryFailed = true;
    throw error;
  } finally {
    try {
      await session.dispose();
    } catch (disposeErr: unknown) {
      if (!primaryFailed) throw disposeErr;
    }
  }
}

async function captureSessionSnapshot(
  session: AnalysisSessionPort,
): Promise<Result<CachedProjectAnalysisSnapshot, { readonly code: WorkflowErrorCode; readonly message: string }>> {
  const graphResult = await session.analyzeDependencyGraph();
  if (!graphResult.ok) return graphResult;
  const unknownsResult = await session.scanUnknowns();
  if (!unknownsResult.ok) return unknownsResult;
  const rawFactsResult = session.extractRawFacts ? await session.extractRawFacts() : undefined;
  const fitResult = session.captureArchitectureFitness
    ? await session.captureArchitectureFitness(graphResult.value)
    : undefined;
  const testsResult = session.discoverRelatedTests
    ? await session.discoverRelatedTests()
    : undefined;
  return ok({
    dependencyGraph: graphResult.value,
    unknowns: unknownsResult.value,
    ...(rawFactsResult !== undefined && rawFactsResult.ok ? { rawFacts: rawFactsResult.value } : {}),
    ...(fitResult !== undefined && fitResult.ok ? { architectureFitness: fitResult.value } : {}),
    ...(testsResult !== undefined && testsResult.ok ? { relatedTestsByFile: testsResult.value } : {}),
  });
}

function buildOkProjectEntry(
  unit: ProjectUnitDescriptor,
  dependencyGraph: DependencyGraphReport,
  unknowns: UnknownScanReport,
): ProjectUnitAnalysisEntry {
  return {
    status: "ok",
    projectId: unit.projectId,
    language: unit.language,
    rootPath: unit.rootPath,
    dependencyGraph,
    unknowns,
    limitations: unknowns.limitations,
  };
}

function buildErrorProjectEntry(
  unit: ProjectUnitDescriptor,
  code: WorkflowErrorCode,
  message: string,
): ProjectUnitAnalysisEntry {
  return {
    status: "error",
    projectId: unit.projectId,
    language: unit.language,
    rootPath: unit.rootPath,
    error: { code, message },
  };
}

function projectCachedGraph(
  snapshot: CachedProjectAnalysisSnapshot,
  view: GraphView | undefined,
): Result<DependencyGraphReport, WorkflowError> {
  if (view === undefined) return ok(snapshot.dependencyGraph);
  if (snapshot.rawFacts === undefined) {
    return err({
      code: "GRAPH_VIEW_UNAVAILABLE",
      message: `Cached analysis snapshot lacks raw facts for view '${view}'.`,
    });
  }
  const projected = projectDependencyGraphView(snapshot.rawFacts, view);
  return projected.ok ? ok(projected.value) : err(projected.error);
}

async function analyzeIsolatedProject(
  ports: AnalyzeWorkspacePorts,
  targetPath: string,
  workspace: WorkspaceDescriptor,
  unit: ProjectUnitDescriptor,
  view: GraphView | undefined,
): Promise<ProjectUnitAnalysisEntry> {
  try {
    const cacheKey = buildProjectSnapshotCacheKey(
      workspace,
      unit,
      undefined,
      ports.analysisContextFingerprint?.(unit),
    );
    const cached = await readCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey);
    if (cached !== null && (view === undefined || cached.rawFacts !== undefined)) {
      const projected = projectCachedGraph(cached, view);
      return projected.ok
        ? buildOkProjectEntry(unit, projected.value, cached.unknowns)
        : buildErrorProjectEntry(unit, projected.error.code, projected.error.message);
    }

    const opened = await ports.openAnalysisSession({ targetPath, projectUnit: unit });
    if (!opened.ok) {
      return buildErrorProjectEntry(unit, opened.error.code, opened.error.message);
    }

    const analyzed = await runInManagedSession(opened.value, async (session) => {
      const snap = await captureSessionSnapshot(session);
      if (!snap.ok) return snap;
      const viewGraph =
        view !== undefined ? await session.analyzeDependencyGraph(view) : ok(snap.value.dependencyGraph);
      if (!viewGraph.ok) return viewGraph;
      return ok({ snapshot: snap.value, viewGraph: viewGraph.value });
    });
    if (!analyzed.ok) {
      return buildErrorProjectEntry(unit, analyzed.error.code, analyzed.error.message);
    }

    await writeCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey, analyzed.value.snapshot);
    return buildOkProjectEntry(unit, analyzed.value.viewGraph, analyzed.value.snapshot.unknowns);
  } catch (error: unknown) {
    return buildErrorProjectEntry(
      unit,
      "ANALYSIS_FAILED",
      error instanceof Error ? error.message : String(error),
    );
  }
}

function mergeDependencyGraphs(
  entries: readonly ProjectUnitAnalysisEntry[],
  view: GraphView | undefined,
): DependencyGraphReport {
  const edges: DependencyEdge[] = [];
  const cycles: DependencyCycle[] = [];
  const files: FileMetrics[] = [];
  const selfLoops: SelfLoopEvidence[] = [];
  const packageEdges: PackageDependencyEdge[] = [];
  const fileToPackageEdges: FileToPackageDependencyEdge[] = [];
  let runtimeEdgeCount = 0;
  let typeOnlyEdgeCount = 0;
  let filesInCyclesCount = 0;
  let anyIncomplete = false;

  for (const entry of entries) {
    if (entry.status !== "ok") continue;
    const g = entry.dependencyGraph;
    edges.push(...g.edges);
    cycles.push(...g.cycles.map((c) => ({ ...c, id: `${entry.projectId}:${c.id}` })));
    files.push(...g.files);
    if (g.selfLoops !== undefined) selfLoops.push(...g.selfLoops);
    if (g.packageEdges !== undefined) {
      packageEdges.push(...g.packageEdges.map((edge) => ({ ...edge, projectId: entry.projectId })));
    }
    if (g.fileToPackageEdges !== undefined) {
      fileToPackageEdges.push(
        ...g.fileToPackageEdges.map((edge) => ({ ...edge, projectId: entry.projectId })),
      );
    }
    if (g.fileLevelImpactIncomplete === true) anyIncomplete = true;
    runtimeEdgeCount += g.summary.runtimeEdgeCount;
    typeOnlyEdgeCount += g.summary.typeOnlyEdgeCount;
    filesInCyclesCount += g.summary.filesInCyclesCount;
  }

  const hotspots = [...files].sort((l, r) =>
    r.hotspotScore !== l.hotspotScore ? r.hotspotScore - l.hotspotScore : l.path.localeCompare(r.path),
  );

  return {
    graphGranularity: view === "packages" ? "package" : "file",
    ...(view !== undefined ? { view } : {}),
    hotspotFormula: HOTSPOT_SCORE_FORMULA,
    summary: {
      fileCount: files.length,
      edgeCount: edges.length,
      runtimeEdgeCount,
      typeOnlyEdgeCount,
      cycleCount: cycles.length,
      filesInCyclesCount,
    },
    edges,
    cycles,
    ...(view !== undefined || selfLoops.length > 0 ? { selfLoops } : {}),
    ...(packageEdges.length > 0 ? { packageEdges } : {}),
    ...(fileToPackageEdges.length > 0 ? { fileToPackageEdges } : {}),
    ...(anyIncomplete ? { fileLevelImpactIncomplete: true } : {}),
    files,
    hotspots,
  };
}

function createEmptyCategoryCounts(): Record<UnknownCategory, number> {
  return {
    dynamic_import: 0,
    dynamic_execution: 0,
    metaprogramming: 0,
    unresolved_import: 0,
    type_bypass: 0,
    unsupported_syntax: 0,
    cross_language_boundary: 0,
    eval_call: 0,
    new_function: 0,
    explicit_any: 0,
  };
}

function mergeUnknownReports(
  entries: readonly ProjectUnitAnalysisEntry[],
  contractSummary: ContractDiscoveryReport,
): UnknownScanReport {
  const items: ResidualUnknown[] = [];
  const bySeverity: Record<UnknownSeverity, number> = { blocking: 0, warning: 0, info: 0 };
  const byCategory = createEmptyCategoryCounts();
  const limitations = new Set<string>(ANALYSIS_LIMITATIONS);

  for (const entry of entries) {
    if (entry.status !== "ok") continue;
    for (const item of entry.unknowns.items) {
      items.push(item);
      bySeverity[item.severity] += 1;
      byCategory[item.category] += 1;
    }
    for (const lim of entry.unknowns.limitations) limitations.add(lim);
  }

  for (const item of contractSummary.unknowns) {
    items.push(item);
    bySeverity[item.severity] += 1;
    byCategory[item.category] += 1;
  }

  return {
    summary: { total: items.length, bySeverity, byCategory },
    items,
    limitations: [...limitations],
  };
}

export async function runMultiProjectAnalyze(
  ports: AnalyzeWorkspacePorts,
  input: AnalyzeWorkspaceInput,
  doctorReport: WorkspaceDoctorReport,
): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>> {
  const projects = doctorReport.descriptor.projects;
  const byProject: ProjectUnitAnalysisEntry[] = [];
  for (const unit of projects) {
    byProject.push(
      await analyzeIsolatedProject(ports, input.targetPath, doctorReport.descriptor, unit, input.view),
    );
  }

  let contractSummary: ContractDiscoveryReport = EMPTY_CONTRACTS;
  if (ports.discoverContracts !== undefined) {
    const discovered = await ports.discoverContracts({
      workspaceRootAbs: input.targetPath,
      projects,
    });
    if (!discovered.ok) {
      return err({ code: discovered.error.code, message: discovered.error.message });
    }
    contractSummary = discovered.value;
  }

  const dependencyGraph = mergeDependencyGraphs(byProject, input.view);
  const fullUnknowns = mergeUnknownReports(byProject, contractSummary);
  const unknownsOptions: UnknownsProjectionOptions | undefined =
    input.unknownsLimit !== undefined || input.onlyBlocking === true
      ? {
          ...(input.unknownsLimit !== undefined ? { unknownsLimit: input.unknownsLimit } : {}),
          ...(input.onlyBlocking === true ? { onlyBlocking: true } : {}),
        }
      : undefined;
  const unknowns = projectUnknownScanReport(fullUnknowns, unknownsOptions);
  const succeededProjects = byProject.filter((entry) => entry.status === "ok").length;
  const failedEntries = byProject.filter((entry) => entry.status === "error");

  const workspaceSummary: WorkspaceAnalysisSummary = {
    totalProjects: byProject.length,
    succeededProjects,
    failedProjects: failedEntries.length,
    totalFiles: dependencyGraph.summary.fileCount,
    totalEdges: dependencyGraph.summary.edgeCount,
    totalCycles: dependencyGraph.summary.cycleCount,
    totalUnknowns: fullUnknowns.summary.total,
    contractAssetCount: contractSummary.assets.length,
    contractImpactLinkCount: contractSummary.impactLinks.length,
  };

  const limitations = new Set<string>([...unknowns.limitations, ...contractSummary.limitations]);
  for (const failed of failedEntries) {
    limitations.add(
      `Project unit '${failed.projectId}' failed isolated analysis (${failed.error.code}): ${failed.error.message}`,
    );
  }

  return ok({
    schemaVersion: "1.0",
    projectScope: "workspace",
    workspace: doctorReport.descriptor,
    health: { status: doctorReport.status, checks: doctorReport.checks },
    dependencyGraph,
    unknowns,
    workspaceSummary,
    byProject,
    contractSummary,
    limitations: [...limitations],
  });
}
