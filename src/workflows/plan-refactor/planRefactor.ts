import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { buildRefactorPlan, computeEvolutionMetrics } from "../../modules/analysis/public.js";
import type {
  AnalysisError,
  EvolutionEvidenceReport,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type { WorkspaceDescriptor, WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import {
  buildProjectSnapshotCacheKey,
  readCachedProjectSnapshotSafely,
  writeCachedProjectSnapshotSafely,
} from "../shared/analysisSnapshotCachePort.js";
import type { CachedProjectAnalysisSnapshot } from "../shared/analysisSnapshotCachePort.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { loadOptionalSarifEvidence } from "../shared/sarifIngestionPort.js";
import type { LoadedSarifEvidence } from "../shared/sarifIngestionPort.js";
import { runMultiProjectPlan } from "./multiProjectPlanner.js";
import type { PlanSnapshotData } from "./multiProjectPlanner.js";
import type { PlanAnalysisSessionPort, PlanRefactorPorts } from "./ports.js";
import type {
  PlanRefactorInput,
  PlanRefactorReport,
  PlanWorkflowError,
} from "./types.js";

function buildExternalTypecheckLimitation(projectUnit: ProjectUnitDescriptor): string {
  return `Read-only L1 planning for '${projectUnit.language}' did not invoke external typecheck toolchain; run verification to execute L2 typecheck.`;
}

function buildEmptyExternalDiagnostics(projectUnit: ProjectUnitDescriptor): TypeDiagnosticsReport {
  return {
    languageId: projectUnit.language,
    projectId: projectUnit.projectId,
    analyzer: { name: projectUnit.language, version: "external-not-run" },
    summary: { total: 0, errorCount: 0, warningCount: 0, suggestionCount: 0, messageCount: 0 },
    diagnostics: [],
  };
}

async function collectOptionalBuiltinDiagnostics(
  session: PlanAnalysisSessionPort,
): Promise<Result<TypeDiagnosticsReport | null, AnalysisError>> {
  if (session.supportsBuiltinTypeDiagnostics === false) {
    return ok(null);
  }
  const diagResult = await session.collectTypeDiagnostics();
  if (!diagResult.ok) {
    return diagResult.error.code === "BUILTIN_TYPECHECK_UNSUPPORTED" ? ok(null) : diagResult;
  }
  return ok(diagResult.value);
}

function toPlanSnapshotData(
  projectUnit: ProjectUnitDescriptor,
  cached: CachedProjectAnalysisSnapshot & {
    readonly architectureFitness: NonNullable<CachedProjectAnalysisSnapshot["architectureFitness"]>;
    readonly relatedTestsByFile: NonNullable<CachedProjectAnalysisSnapshot["relatedTestsByFile"]>;
    readonly builtinDiagnostics: TypeDiagnosticsReport | null;
  },
): PlanSnapshotData {
  const hasBuiltin = cached.builtinDiagnostics !== null;
  return {
    dependencyGraph: cached.dependencyGraph,
    unknowns: cached.unknowns,
    diagnostics: hasBuiltin ? cached.builtinDiagnostics : buildEmptyExternalDiagnostics(projectUnit),
    architectureFitness: cached.architectureFitness,
    relatedTestFilesByFile: cached.relatedTestsByFile,
    extraLimitations: hasBuiltin ? [] : [buildExternalTypecheckLimitation(projectUnit)],
  };
}

async function ensureBaseSnapshotParts(
  session: PlanAnalysisSessionPort,
  partialCached: CachedProjectAnalysisSnapshot | null | undefined,
) {
  if (
    partialCached?.dependencyGraph !== undefined &&
    partialCached.unknowns !== undefined &&
    partialCached.architectureFitness !== undefined &&
    partialCached.relatedTestsByFile !== undefined
  ) {
    return ok({
      dependencyGraph: partialCached.dependencyGraph,
      unknowns: partialCached.unknowns,
      architectureFitness: partialCached.architectureFitness,
      relatedTestsByFile: partialCached.relatedTestsByFile,
    });
  }
  const graphResult = await session.analyzeDependencyGraph();
  if (!graphResult.ok) return graphResult;
  const unknownsResult = await session.scanUnknowns();
  if (!unknownsResult.ok) return unknownsResult;
  const fitnessResult = await session.captureArchitectureFitness(graphResult.value);
  if (!fitnessResult.ok) return fitnessResult;
  const relatedResult = await session.discoverRelatedTests();
  if (!relatedResult.ok) return relatedResult;
  return ok({
    dependencyGraph: graphResult.value,
    unknowns: unknownsResult.value,
    architectureFitness: fitnessResult.value,
    relatedTestsByFile: relatedResult.value,
  });
}

async function capturePlanSnapshot(
  session: PlanAnalysisSessionPort,
  projectUnit: ProjectUnitDescriptor,
  partialCached?: CachedProjectAnalysisSnapshot | null,
): Promise<Result<{ readonly planData: PlanSnapshotData; readonly cacheValue: CachedProjectAnalysisSnapshot }, AnalysisError>> {
  const baseRes = await ensureBaseSnapshotParts(session, partialCached);
  if (!baseRes.ok) return baseRes;

  const builtinDiagResult = await collectOptionalBuiltinDiagnostics(session);
  if (!builtinDiagResult.ok) return builtinDiagResult;

  const complete = {
    ...baseRes.value,
    builtinDiagnostics: builtinDiagResult.value,
    ...(partialCached?.rawFacts !== undefined ? { rawFacts: partialCached.rawFacts } : {}),
  };
  return ok({ planData: toPlanSnapshotData(projectUnit, complete), cacheValue: complete });
}

async function resolvePlanSnapshotWithCache(
  ports: PlanRefactorPorts,
  targetPath: string,
  workspace: WorkspaceDescriptor,
  projectUnit: ProjectUnitDescriptor,
): Promise<Result<PlanSnapshotData, AnalysisError>> {
  const cacheKey = buildProjectSnapshotCacheKey(
    workspace,
    projectUnit,
    undefined,
    ports.analysisContextFingerprint?.(projectUnit),
  );
  const cached = await readCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey);
  if (
    cached !== null &&
    cached.architectureFitness !== undefined &&
    cached.relatedTestsByFile !== undefined &&
    cached.builtinDiagnostics !== undefined
  ) {
    return ok(
      toPlanSnapshotData(projectUnit, {
        ...cached,
        architectureFitness: cached.architectureFitness,
        relatedTestsByFile: cached.relatedTestsByFile,
        builtinDiagnostics: cached.builtinDiagnostics,
      }),
    );
  }

  const opened = await ports.openAnalysisSession({ targetPath, projectUnit });
  if (!opened.ok) return opened;

  const captured = await executeWithManagedSession(opened.value, (session) =>
    capturePlanSnapshot(session, projectUnit, cached),
  );
  if (!captured.ok) return captured;

  await writeCachedProjectSnapshotSafely(ports.analysisSnapshotCache, cacheKey, captured.value.cacheValue);
  return ok(captured.value.planData);
}

async function executeWithManagedSession<T>(
  session: PlanAnalysisSessionPort,
  work: (activeSession: PlanAnalysisSessionPort) => Promise<T>,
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
      if (!hasPrimaryError) throw disposeError;
    }
  }
}

async function runSingleProjectPlan(
  ports: PlanRefactorPorts,
  input: PlanRefactorInput,
  doctorReport: WorkspaceDoctorReport,
  evolution: EvolutionEvidenceReport | undefined,
  sarifEvidence: LoadedSarifEvidence | undefined,
): Promise<Result<PlanRefactorReport, PlanWorkflowError>> {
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

  const snapshotResult = await resolvePlanSnapshotWithCache(
    ports,
    input.targetPath,
    doctorReport.descriptor,
    projectResult.value,
  );
  if (!snapshotResult.ok) {
    return err({ code: snapshotResult.error.code, message: snapshotResult.error.message });
  }

  const snapshot = snapshotResult.value;
  const projectRoot = projectResult.value.rootPath;
  const graphFileSet = new Set(snapshot.dependencyGraph.files.map((item) => item.path));
  const scopedFindings =
    sarifEvidence === undefined
      ? undefined
      : projectRoot === "."
        ? sarifEvidence.externalFindings
        : sarifEvidence.externalFindings.filter(
            (item) => graphFileSet.has(item.file) || item.file.startsWith(`${projectRoot}/`),
          );
  const plan = buildRefactorPlan({
    dependencyGraph: snapshot.dependencyGraph,
    unknowns: snapshot.unknowns,
    diagnostics: snapshot.diagnostics,
    architectureFitness: snapshot.architectureFitness,
    relatedTestFilesByFile: snapshot.relatedTestFilesByFile,
    ...(evolution !== undefined ? { evolution } : {}),
    ...(scopedFindings !== undefined && scopedFindings.length > 0
      ? { externalFindings: scopedFindings }
      : {}),
  });

  const limitations = [
    ...new Set([
      ...snapshot.unknowns.limitations,
      ...plan.limitations,
      ...snapshot.extraLimitations,
      ...(evolution?.limitations ?? []),
      ...(sarifEvidence?.report.limitations ?? []),
    ]),
  ];

  return ok({
    schemaVersion: "1.0",
    projectScope: "single",
    workspace: doctorReport.descriptor,
    health: { status: doctorReport.status, checks: doctorReport.checks },
    dependencyGraphSummary: snapshot.dependencyGraph.summary,
    unknownsSummary: snapshot.unknowns.summary,
    diagnostics: snapshot.diagnostics,
    plan,
    limitations,
  });
}

export async function runPlanRefactor(
  ports: PlanRefactorPorts,
  input: PlanRefactorInput,
): Promise<Result<PlanRefactorReport, PlanWorkflowError>> {
  const inspectInput =
    input.tsconfigPath !== undefined
      ? { targetPath: input.targetPath, tsconfigPath: input.tsconfigPath }
      : { targetPath: input.targetPath };

  const workspaceResult = await ports.inspectWorkspace(inspectInput);
  if (!workspaceResult.ok) {
    return err({ code: workspaceResult.error.code, message: workspaceResult.error.message });
  }

  const sarifRes = await loadOptionalSarifEvidence(
    ports.sarifIngestion,
    input.targetPath,
    input.sarifPaths,
  );
  if (!sarifRes.ok) {
    return err({ code: sarifRes.error.code, message: sarifRes.error.message });
  }
  const sarifEvidence = sarifRes.value;

  const evolution =
    ports.gitEvolution !== undefined
      ? computeEvolutionMetrics(await ports.gitEvolution.readCommitHistory(input.targetPath))
      : undefined;

  const doctorReport = workspaceResult.value;
  if (
    input.projectId === undefined &&
    input.tsconfigPath === undefined &&
    doctorReport.descriptor.projects.length >= 2
  ) {
    return runMultiProjectPlan(
      ports,
      input,
      doctorReport,
      (unit) => resolvePlanSnapshotWithCache(ports, input.targetPath, doctorReport.descriptor, unit),
      evolution,
      sarifEvidence,
    );
  }

  return runSingleProjectPlan(ports, input, doctorReport, evolution, sarifEvidence);
}
