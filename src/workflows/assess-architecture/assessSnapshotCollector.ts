import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { ANALYSIS_LIMITATIONS, HOTSPOT_SCORE_FORMULA } from "../../modules/analysis/public.js";
import type {
  ArchitectureFitnessSnapshot,
  DependencyCycle,
  DependencyEdge,
  DependencyGraphReport,
  EscapeHatchFinding,
  FileComplexityMetrics,
  FileMetrics,
  FileProjectOwner,
  ResidualUnknown,
  UnknownCategory,
  UnknownScanReport,
  UnknownSeverity,
} from "../../modules/analysis/public.js";
import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { WorkspaceDescriptor } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import {
  buildProjectSnapshotCacheKey,
  readCachedProjectSnapshotSafely,
  writeCachedProjectSnapshotSafely,
} from "../shared/analysisSnapshotCachePort.js";
import type { AssessAnalysisSessionPort, AssessArchitecturePorts } from "./ports.js";
import type { AssessWorkflowError, ProjectUnitAssessmentEntry } from "./types.js";

export interface CollectedUnitSnapshot {
  readonly unit: ProjectUnitDescriptor;
  readonly graph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly fitness: ArchitectureFitnessSnapshot;
  readonly relatedTests: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
}

export interface MergedAssessmentSnapshots {
  readonly graph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly fitness: ArchitectureFitnessSnapshot;
  readonly relatedTests: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly projectByFile: Readonly<Record<WorkspacePath, FileProjectOwner>>;
}

async function runManagedSession<T>(
  session: AssessAnalysisSessionPort,
  work: (active: AssessAnalysisSessionPort) => Promise<T>,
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

async function collectSingleUnitSnapshot(
  ports: AssessArchitecturePorts,
  targetPath: string,
  workspace: WorkspaceDescriptor,
  unit: ProjectUnitDescriptor,
): Promise<Result<CollectedUnitSnapshot, AssessWorkflowError>> {
  const cacheKey = buildProjectSnapshotCacheKey(
    workspace,
    unit,
    undefined,
    ports.analysisContextFingerprint?.(unit),
  );
  const cached = await readCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey);
  if (
    cached !== null &&
    cached.architectureFitness !== undefined &&
    cached.relatedTestsByFile !== undefined
  ) {
    return ok({
      unit,
      graph: cached.dependencyGraph,
      unknowns: cached.unknowns,
      fitness: cached.architectureFitness,
      relatedTests: cached.relatedTestsByFile,
    });
  }

  const opened = await ports.openAnalysisSession({ targetPath, projectUnit: unit });
  if (!opened.ok) {
    return err({ code: opened.error.code, message: opened.error.message });
  }

  const captured = await runManagedSession(opened.value, async (session) => {
    const graphRes = await session.analyzeDependencyGraph();
    if (!graphRes.ok) return graphRes;
    const unkRes = await session.scanUnknowns();
    if (!unkRes.ok) return unkRes;
    const fitRes = await session.captureArchitectureFitness(graphRes.value);
    if (!fitRes.ok) return fitRes;
    const testsRes = await session.discoverRelatedTests();
    if (!testsRes.ok) return testsRes;
    return ok({
      unit,
      graph: graphRes.value,
      unknowns: unkRes.value,
      fitness: fitRes.value,
      relatedTests: testsRes.value,
    });
  });
  if (!captured.ok) {
    return err({ code: captured.error.code, message: captured.error.message });
  }

  const snap = captured.value;
  await writeCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey, {
    dependencyGraph: snap.graph,
    unknowns: snap.unknowns,
    architectureFitness: snap.fitness,
    relatedTestsByFile: snap.relatedTests,
    ...(cached?.rawFacts !== undefined ? { rawFacts: cached.rawFacts } : {}),
    ...(cached?.builtinDiagnostics !== undefined
      ? { builtinDiagnostics: cached.builtinDiagnostics }
      : {}),
  });
  return ok(snap);
}

export async function collectProjectAssessmentSnapshots(
  ports: AssessArchitecturePorts,
  targetPath: string,
  workspace: WorkspaceDescriptor,
  targetUnits: readonly ProjectUnitDescriptor[],
  isWorkspaceScope: boolean,
): Promise<
  Result<
    {
      readonly snapshots: readonly CollectedUnitSnapshot[];
      readonly byProject: readonly ProjectUnitAssessmentEntry[];
      readonly extraLimitations: readonly string[];
    },
    AssessWorkflowError
  >
> {
  const snapshots: CollectedUnitSnapshot[] = [];
  const byProject: ProjectUnitAssessmentEntry[] = [];
  const extraLimitations: string[] = [];

  for (const unit of targetUnits) {
    const collected = await collectSingleUnitSnapshot(ports, targetPath, workspace, unit);
    if (!collected.ok) {
      if (!isWorkspaceScope) return collected;
      byProject.push({
        status: "error",
        projectId: unit.projectId,
        language: unit.language,
        rootPath: unit.rootPath,
        error: collected.error,
      });
      extraLimitations.push(
        `Project unit '${unit.projectId}' failed isolated assessment (${collected.error.code}): ${collected.error.message}`,
      );
      continue;
    }

    const snap = collected.value;
    snapshots.push(snap);
    byProject.push({
      status: "ok",
      projectId: unit.projectId,
      language: unit.language,
      rootPath: unit.rootPath,
      fileCount: snap.graph.summary.fileCount,
      edgeCount: snap.graph.summary.edgeCount,
      cycleCount: snap.graph.summary.cycleCount,
      unknownCount: snap.unknowns.summary.total,
      escapeHatchCount: snap.fitness.escapeHatches.length,
    });
  }

  return ok({ snapshots, byProject, extraLimitations });
}

function orderSnapshotsByPrecedence(
  snapshots: readonly CollectedUnitSnapshot[],
): readonly CollectedUnitSnapshot[] {
  return [...snapshots].sort(
    (l, r) => (l.unit.language === "javascript" ? 1 : 0) - (r.unit.language === "javascript" ? 1 : 0),
  );
}

function unknownKey(item: ResidualUnknown): string {
  return `${item.file}\0${String(item.position.line)}:${String(item.position.column)}\0${item.category}\0${item.rawCategory}`;
}

function mergeUnknowns(
  snapshots: readonly CollectedUnitSnapshot[],
  contractSummary: ContractDiscoveryReport | undefined,
): UnknownScanReport {
  const items: ResidualUnknown[] = [];
  const seen = new Set<string>();
  const bySeverity: Record<UnknownSeverity, number> = { blocking: 0, warning: 0, info: 0 };
  const byCategory: Record<UnknownCategory, number> = {
    dynamic_import: 0, dynamic_execution: 0, metaprogramming: 0, unresolved_import: 0,
    type_bypass: 0, unsupported_syntax: 0, cross_language_boundary: 0,
    eval_call: 0, new_function: 0, explicit_any: 0,
  };
  const limitations = new Set<string>(ANALYSIS_LIMITATIONS);

  const coveredNonJsFiles = new Set<WorkspacePath>();
  for (const snap of orderSnapshotsByPrecedence(snapshots)) {
    const isJs = snap.unit.language === "javascript";
    if (!isJs) {
      for (const file of snap.graph.files) coveredNonJsFiles.add(file.path);
    }
    for (const item of snap.unknowns.items) {
      if (isJs && coveredNonJsFiles.has(item.file)) continue;
      const key = unknownKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
      bySeverity[item.severity] += 1;
      byCategory[item.category] += 1;
    }
    for (const lim of snap.unknowns.limitations) limitations.add(lim);
  }
  for (const item of contractSummary?.unknowns ?? []) {
    const key = unknownKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
    bySeverity[item.severity] += 1;
    byCategory[item.category] += 1;
  }
  return { summary: { total: items.length, bySeverity, byCategory }, items, limitations: [...limitations] };
}

interface AssessMergeAcc {
  readonly fileMap: Map<WorkspacePath, FileMetrics>;
  readonly edgeMap: Map<string, DependencyEdge>;
  readonly cycleMap: Map<string, DependencyCycle>;
  readonly hatchMap: Map<string, EscapeHatchFinding>;
  readonly complexityMap: Map<WorkspacePath, FileComplexityMetrics>;
  readonly relatedTests: Record<WorkspacePath, readonly WorkspacePath[]>;
  readonly projectByFile: Record<WorkspacePath, FileProjectOwner>;
}

function accumulateSnapshot(acc: AssessMergeAcc, snap: CollectedUnitSnapshot, prefix: string): void {
  for (const file of snap.graph.files) {
    if (!acc.fileMap.has(file.path)) {
      acc.fileMap.set(file.path, file);
      acc.projectByFile[file.path] = { projectId: snap.unit.projectId, language: snap.unit.language };
    }
  }
  for (const edge of snap.graph.edges) {
    const key = `${edge.from}\0${edge.to}`;
    const prev = acc.edgeMap.get(key);
    if (prev === undefined || (prev.kind === "type-only" && edge.kind === "runtime")) {
      acc.edgeMap.set(key, edge);
    }
  }
  for (const cycle of snap.graph.cycles) {
    const sig = [...cycle.files].sort().join("\0");
    if (!acc.cycleMap.has(sig)) acc.cycleMap.set(sig, { ...cycle, id: `${prefix}${cycle.id}` });
  }
  for (const hatch of snap.fitness.escapeHatches) {
    const key = `${hatch.file}\0${String(hatch.position.line)}:${String(hatch.position.column)}\0${hatch.rawKind}`;
    if (!acc.hatchMap.has(key)) acc.hatchMap.set(key, hatch);
  }
  for (const fc of snap.fitness.fileComplexity) {
    if (!acc.complexityMap.has(fc.file)) acc.complexityMap.set(fc.file, fc);
  }
  for (const [file, tests] of Object.entries(snap.relatedTests) as [WorkspacePath, readonly WorkspacePath[]][]) {
    if (acc.relatedTests[file] === undefined) acc.relatedTests[file] = tests;
  }
}

export function mergeCollectedSnapshots(
  snapshots: readonly CollectedUnitSnapshot[],
  contractSummary: ContractDiscoveryReport | undefined,
): MergedAssessmentSnapshots {
  const acc: AssessMergeAcc = {
    fileMap: new Map(),
    edgeMap: new Map(),
    cycleMap: new Map(),
    hatchMap: new Map(),
    complexityMap: new Map(),
    relatedTests: {},
    projectByFile: {},
  };

  for (const snap of orderSnapshotsByPrecedence(snapshots)) {
    const prefix = snapshots.length > 1 ? `${snap.unit.projectId}:` : "";
    accumulateSnapshot(acc, snap, prefix);
  }

  const files = [...acc.fileMap.values()];
  const edges = [...acc.edgeMap.values()];
  const cycles = [...acc.cycleMap.values()];
  const escapeHatches = [...acc.hatchMap.values()];
  const fileComplexity = [...acc.complexityMap.values()];
  const runtimeEdgeCount = edges.filter((e) => e.kind === "runtime").length;
  const filesInCyclesCount = new Set(cycles.flatMap((c) => c.files)).size;
  const hotspots = [...files].sort((l, r) =>
    r.hotspotScore !== l.hotspotScore ? r.hotspotScore - l.hotspotScore : l.path.localeCompare(r.path),
  );
  return {
    graph: {
      graphGranularity: "file",
      hotspotFormula: HOTSPOT_SCORE_FORMULA,
      summary: {
        fileCount: files.length,
        edgeCount: edges.length,
        runtimeEdgeCount,
        typeOnlyEdgeCount: edges.length - runtimeEdgeCount,
        cycleCount: cycles.length,
        filesInCyclesCount,
      },
      edges,
      cycles,
      files,
      hotspots,
    },
    unknowns: mergeUnknowns(snapshots, contractSummary),
    fitness: { cycleCount: cycles.length, cycles, escapeHatches, fileComplexity },
    relatedTests: acc.relatedTests,
    projectByFile: acc.projectByFile,
  };
}
