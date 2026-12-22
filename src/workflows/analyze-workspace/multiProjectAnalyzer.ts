import type { GraphView, ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import {
  ANALYSIS_LIMITATIONS,
  projectDependencyGraphView,
  projectUnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  DependencyGraphReport,
  ResidualUnknown,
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
import { mergeDeduplicatedDependencyGraphs } from "./graphDeduplicator.js";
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

    const snapshotToCache =
      cached?.builtinDiagnostics !== undefined && analyzed.value.snapshot.builtinDiagnostics === undefined
        ? { ...analyzed.value.snapshot, builtinDiagnostics: cached.builtinDiagnostics }
        : analyzed.value.snapshot;
    await writeCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey, snapshotToCache);
    return buildOkProjectEntry(unit, analyzed.value.viewGraph, analyzed.value.snapshot.unknowns);
  } catch (error: unknown) {
    return buildErrorProjectEntry(
      unit,
      "ANALYSIS_FAILED",
      error instanceof Error ? error.message : String(error),
    );
  }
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

function unknownDedupKey(item: ResidualUnknown): string {
  return `${item.file}\0${String(item.position.line)}:${String(item.position.column)}\0${item.category}\0${item.rawCategory}`;
}

function mergeUnknownReports(
  entries: readonly ProjectUnitAnalysisEntry[],
  contractSummary: ContractDiscoveryReport,
): UnknownScanReport {
  const items: ResidualUnknown[] = [];
  const seenKeys = new Set<string>();
  const bySeverity: Record<UnknownSeverity, number> = { blocking: 0, warning: 0, info: 0 };
  const byCategory = createEmptyCategoryCounts();
  const limitations = new Set<string>(ANALYSIS_LIMITATIONS);

  const orderedEntries = [...entries].sort(
    (l, r) => (l.language === "javascript" ? 1 : 0) - (r.language === "javascript" ? 1 : 0),
  );
  const coveredNonJsFiles = new Set<string>();

  for (const entry of orderedEntries) {
    if (entry.status !== "ok") continue;
    const isJs = entry.language === "javascript";
    if (!isJs) {
      for (const file of entry.dependencyGraph.files) coveredNonJsFiles.add(file.path);
    }
    for (const item of entry.unknowns.items) {
      if (isJs && coveredNonJsFiles.has(item.file)) continue;
      const key = unknownDedupKey(item);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      items.push(item);
      bySeverity[item.severity] += 1;
      byCategory[item.category] += 1;
    }
    for (const lim of entry.unknowns.limitations) limitations.add(lim);
  }

  for (const item of contractSummary.unknowns) {
    const key = unknownDedupKey(item);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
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

function checkAllProjectsUnavailableView(
  byProject: readonly ProjectUnitAnalysisEntry[],
  view: GraphView | undefined,
): WorkflowError | null {
  if (
    view === undefined ||
    byProject.length === 0 ||
    !byProject.every(
      (entry) => entry.status === "error" && entry.error.code === "GRAPH_VIEW_UNAVAILABLE",
    )
  ) {
    return null;
  }
  const projectIds = byProject.map((entry) => entry.projectId).join(", ");
  return {
    code: "GRAPH_VIEW_UNAVAILABLE",
    message: `No project unit in workspace (${projectIds}) supports requested graph view '${view}'.`,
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

  const viewErr = checkAllProjectsUnavailableView(byProject, input.view);
  if (viewErr !== null) return err(viewErr);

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

  const dependencyGraph = mergeDeduplicatedDependencyGraphs(byProject, input.view);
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
