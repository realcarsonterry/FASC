import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { ANALYSIS_LIMITATIONS, HOTSPOT_SCORE_FORMULA } from "../../modules/analysis/public.js";
import type {
  DependencyCycle,
  DependencyEdge,
  DependencyGraphReport,
  FileMetrics,
  ResidualUnknown,
  UnknownCategory,
  UnknownScanReport,
  UnknownSeverity,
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
  const fitResult = session.captureArchitectureFitness
    ? await session.captureArchitectureFitness(graphResult.value)
    : undefined;
  const testsResult = session.discoverRelatedTests
    ? await session.discoverRelatedTests()
    : undefined;
  return ok({
    dependencyGraph: graphResult.value,
    unknowns: unknownsResult.value,
    ...(fitResult !== undefined && fitResult.ok ? { architectureFitness: fitResult.value } : {}),
    ...(testsResult !== undefined && testsResult.ok ? { relatedTestsByFile: testsResult.value } : {}),
  });
}

function buildOkProjectEntry(
  unit: ProjectUnitDescriptor,
  snapshot: CachedProjectAnalysisSnapshot,
): ProjectUnitAnalysisEntry {
  return {
    status: "ok",
    projectId: unit.projectId,
    language: unit.language,
    rootPath: unit.rootPath,
    dependencyGraph: snapshot.dependencyGraph,
    unknowns: snapshot.unknowns,
    limitations: snapshot.unknowns.limitations,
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

async function analyzeIsolatedProject(
  ports: AnalyzeWorkspacePorts,
  targetPath: string,
  workspace: WorkspaceDescriptor,
  unit: ProjectUnitDescriptor,
): Promise<ProjectUnitAnalysisEntry> {
  try {
    const cacheKey = buildProjectSnapshotCacheKey(
      workspace,
      unit,
      undefined,
      ports.analysisContextFingerprint?.(unit),
    );
    const cached = await readCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey);
    if (cached !== null) {
      return buildOkProjectEntry(unit, cached);
    }

    const opened = await ports.openAnalysisSession({ targetPath, projectUnit: unit });
    if (!opened.ok) {
      return buildErrorProjectEntry(unit, opened.error.code, opened.error.message);
    }

    const analyzed = await runInManagedSession(opened.value, captureSessionSnapshot);
    if (!analyzed.ok) {
      return buildErrorProjectEntry(unit, analyzed.error.code, analyzed.error.message);
    }

    await writeCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey, analyzed.value);
    return buildOkProjectEntry(unit, analyzed.value);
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
): DependencyGraphReport {
  const edges: DependencyEdge[] = [];
  const cycles: DependencyCycle[] = [];
  const files: FileMetrics[] = [];
  let runtimeEdgeCount = 0;
  let typeOnlyEdgeCount = 0;
  let filesInCyclesCount = 0;

  for (const entry of entries) {
    if (entry.status !== "ok") continue;
    const g = entry.dependencyGraph;
    edges.push(...g.edges);
    cycles.push(...g.cycles.map((c) => ({ ...c, id: `${entry.projectId}:${c.id}` })));
    files.push(...g.files);
    runtimeEdgeCount += g.summary.runtimeEdgeCount;
    typeOnlyEdgeCount += g.summary.typeOnlyEdgeCount;
    filesInCyclesCount += g.summary.filesInCyclesCount;
  }

  const hotspots = [...files].sort((l, r) =>
    r.hotspotScore !== l.hotspotScore ? r.hotspotScore - l.hotspotScore : l.path.localeCompare(r.path),
  );

  return {
    graphGranularity: "file",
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
      await analyzeIsolatedProject(ports, input.targetPath, doctorReport.descriptor, unit),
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

  const dependencyGraph = mergeDependencyGraphs(byProject);
  const unknowns = mergeUnknownReports(byProject, contractSummary);
  const succeededProjects = byProject.filter((entry) => entry.status === "ok").length;
  const failedEntries = byProject.filter((entry) => entry.status === "error");

  const workspaceSummary: WorkspaceAnalysisSummary = {
    totalProjects: byProject.length,
    succeededProjects,
    failedProjects: failedEntries.length,
    totalFiles: dependencyGraph.summary.fileCount,
    totalEdges: dependencyGraph.summary.edgeCount,
    totalCycles: dependencyGraph.summary.cycleCount,
    totalUnknowns: unknowns.summary.total,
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
