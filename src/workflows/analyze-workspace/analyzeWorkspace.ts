import type { GraphView, ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import {
  projectDependencyGraphView,
  projectUnknownScanReport,
} from "../../modules/analysis/public.js";
import type {
  DependencyGraphReport,
  UnknownScanReport,
  UnknownsProjectionOptions,
} from "../../modules/analysis/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  buildProjectSnapshotCacheKey,
  readCachedProjectSnapshotSafely,
  writeCachedProjectSnapshotSafely,
} from "../shared/analysisSnapshotCachePort.js";
import type { CachedProjectAnalysisSnapshot } from "../shared/analysisSnapshotCachePort.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { runMultiProjectAnalyze } from "./multiProjectAnalyzer.js";
import type { AnalysisSessionPort, AnalyzeWorkspacePorts } from "./ports.js";
import type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspaceReport,
  WorkflowError,
} from "./types.js";

async function executeWithManagedSession<T>(
  session: AnalysisSessionPort,
  work: (activeSession: AnalysisSessionPort) => Promise<T>,
): Promise<T> {
  let hasPrimaryError = false;
  try {
    return await work(session);
  } catch (error: unknown) {
    hasPrimaryError = true;
    throw error;
  } finally {
    try {
      await session.dispose();
    } catch (disposeError: unknown) {
      if (!hasPrimaryError) {
        throw disposeError;
      }
    }
  }
}

function projectSnapshotForView(
  snapshot: CachedProjectAnalysisSnapshot,
  view: GraphView | undefined,
): Result<DependencyGraphReport, WorkflowError> {
  if (view === undefined) return ok(snapshot.dependencyGraph);
  if (snapshot.rawFacts === undefined) {
    return err({
      code: "GRAPH_VIEW_UNAVAILABLE",
      message: `Cached analysis snapshot does not contain raw facts needed to derive view '${view}'.`,
    });
  }
  const projected = projectDependencyGraphView(snapshot.rawFacts, view);
  return projected.ok ? ok(projected.value) : err(projected.error);
}

async function analyzeProjectWithCache(
  ports: AnalyzeWorkspacePorts,
  targetPath: string,
  workspace: WorkspaceDescriptor,
  projectUnit: ProjectUnitDescriptor,
  view: GraphView | undefined,
  unknownsOptions: UnknownsProjectionOptions | undefined,
): Promise<Result<{ readonly dependencyGraph: DependencyGraphReport; readonly unknowns: UnknownScanReport }, WorkflowError>> {
  const cacheKey = buildProjectSnapshotCacheKey(
    workspace,
    projectUnit,
    undefined,
    ports.analysisContextFingerprint?.(projectUnit),
  );
  const cached = await readCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey);
  if (cached !== null && (view === undefined || cached.rawFacts !== undefined)) {
    const graphForView = projectSnapshotForView(cached, view);
    if (!graphForView.ok) return graphForView;
    return ok({
      dependencyGraph: graphForView.value,
      unknowns: projectUnknownScanReport(cached.unknowns, unknownsOptions),
    });
  }

  const opened = await ports.openAnalysisSession({ targetPath, projectUnit });
  if (!opened.ok) {
    return err({ code: opened.error.code, message: opened.error.message });
  }

  const analysis = await executeWithManagedSession(opened.value, async (session) => {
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
    const viewGraphResult =
      view !== undefined ? await session.analyzeDependencyGraph(view) : ok(graphResult.value);
    if (!viewGraphResult.ok) return viewGraphResult;

    const snapshot: CachedProjectAnalysisSnapshot = {
      dependencyGraph: graphResult.value,
      unknowns: unknownsResult.value,
      ...(rawFactsResult !== undefined && rawFactsResult.ok ? { rawFacts: rawFactsResult.value } : {}),
      ...(fitResult !== undefined && fitResult.ok ? { architectureFitness: fitResult.value } : {}),
      ...(testsResult !== undefined && testsResult.ok ? { relatedTestsByFile: testsResult.value } : {}),
    };
    return ok({ snapshot, viewGraph: viewGraphResult.value });
  });
  if (!analysis.ok) {
    return err({ code: analysis.error.code, message: analysis.error.message });
  }

  const snapshotToCache =
    cached?.builtinDiagnostics !== undefined && analysis.value.snapshot.builtinDiagnostics === undefined
      ? { ...analysis.value.snapshot, builtinDiagnostics: cached.builtinDiagnostics }
      : analysis.value.snapshot;
  await writeCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey, snapshotToCache);
  return ok({
    dependencyGraph: analysis.value.viewGraph,
    unknowns: projectUnknownScanReport(analysis.value.snapshot.unknowns, unknownsOptions),
  });
}

export async function runAnalyzeWorkspace(
  ports: AnalyzeWorkspacePorts,
  input: AnalyzeWorkspaceInput,
): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>> {
  const inspectInput =
    input.tsconfigPath !== undefined
      ? { targetPath: input.targetPath, tsconfigPath: input.tsconfigPath }
      : { targetPath: input.targetPath };

  const workspaceResult = await ports.inspectWorkspace(inspectInput);
  if (!workspaceResult.ok) {
    return err({
      code: workspaceResult.error.code,
      message: workspaceResult.error.message,
    });
  }

  const doctorReport = workspaceResult.value;
  if (
    input.projectId === undefined &&
    input.tsconfigPath === undefined &&
    doctorReport.descriptor.projects.length >= 2
  ) {
    return runMultiProjectAnalyze(ports, input, doctorReport);
  }

  const projectResult = resolveProjectUnit(
    doctorReport.descriptor.projects,
    {
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    { fallbackEmptyToTsconfigNotFound: ports.fallbackEmptyToTsconfigNotFound ?? true },
  );
  if (!projectResult.ok) {
    return err({ code: projectResult.error.code, message: projectResult.error.message });
  }

  const unknownsOptions: UnknownsProjectionOptions | undefined =
    input.unknownsLimit !== undefined || input.onlyBlocking === true
      ? {
          ...(input.unknownsLimit !== undefined ? { unknownsLimit: input.unknownsLimit } : {}),
          ...(input.onlyBlocking === true ? { onlyBlocking: true } : {}),
        }
      : undefined;

  const analysis = await analyzeProjectWithCache(
    ports,
    input.targetPath,
    doctorReport.descriptor,
    projectResult.value,
    input.view,
    unknownsOptions,
  );
  if (!analysis.ok) {
    return analysis;
  }

  return ok({
    schemaVersion: "1.0",
    projectScope: "single",
    workspace: doctorReport.descriptor,
    health: {
      status: doctorReport.status,
      checks: doctorReport.checks,
    },
    dependencyGraph: analysis.value.dependencyGraph,
    unknowns: analysis.value.unknowns,
    limitations: analysis.value.unknowns.limitations,
  });
}
