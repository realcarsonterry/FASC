import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { buildRefactorPlan, computeEvolutionMetrics } from "../../modules/analysis/public.js";
import type {
  AnalysisError,
  EvolutionEvidenceReport,
  TypeDiagnosticsReport,
} from "../../modules/analysis/public.js";
import type { WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { runMultiProjectPlan } from "./multiProjectPlanner.js";
import type { PlanSnapshotData } from "./multiProjectPlanner.js";
import type { PlanAnalysisSessionPort, PlanRefactorPorts } from "./ports.js";
import type {
  PlanRefactorInput,
  PlanRefactorReport,
  PlanWorkflowError,
} from "./types.js";

function buildEmptyExternalDiagnostics(projectUnit: ProjectUnitDescriptor): TypeDiagnosticsReport {
  return {
    languageId: projectUnit.language,
    projectId: projectUnit.projectId,
    analyzer: { name: projectUnit.language, version: "external-not-run" },
    summary: { total: 0, errorCount: 0, warningCount: 0, suggestionCount: 0, messageCount: 0 },
    diagnostics: [],
  };
}

async function capturePlanSnapshot(
  session: PlanAnalysisSessionPort,
  projectUnit: ProjectUnitDescriptor,
): Promise<Result<PlanSnapshotData, AnalysisError>> {
  const graphResult = await session.analyzeDependencyGraph();
  if (!graphResult.ok) return graphResult;
  const unknownsResult = await session.scanUnknowns();
  if (!unknownsResult.ok) return unknownsResult;
  const fitnessResult = await session.captureArchitectureFitness(graphResult.value);
  if (!fitnessResult.ok) return fitnessResult;
  const relatedResult = await session.discoverRelatedTests();
  if (!relatedResult.ok) return relatedResult;

  const extraLimitations: string[] = [];
  let diagnostics: TypeDiagnosticsReport;
  if (session.supportsBuiltinTypeDiagnostics === false) {
    diagnostics = buildEmptyExternalDiagnostics(projectUnit);
    extraLimitations.push(
      `Read-only L1 planning for '${projectUnit.language}' did not invoke external typecheck toolchain; run verification to execute L2 typecheck.`,
    );
  } else {
    const diagResult = await session.collectTypeDiagnostics();
    if (!diagResult.ok) {
      if (diagResult.error.code === "BUILTIN_TYPECHECK_UNSUPPORTED") {
        diagnostics = buildEmptyExternalDiagnostics(projectUnit);
        extraLimitations.push(
          `Read-only L1 planning for '${projectUnit.language}' did not invoke external typecheck toolchain; run verification to execute L2 typecheck.`,
        );
      } else {
        return diagResult;
      }
    } else {
      diagnostics = diagResult.value;
    }
  }

  return ok({
    dependencyGraph: graphResult.value,
    unknowns: unknownsResult.value,
    diagnostics,
    architectureFitness: fitnessResult.value,
    relatedTestFilesByFile: relatedResult.value,
    extraLimitations,
  });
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

  const opened = await ports.openAnalysisSession({
    targetPath: input.targetPath,
    projectUnit: projectResult.value,
  });
  if (!opened.ok) {
    return err({ code: opened.error.code, message: opened.error.message });
  }

  const snapshotResult = await executeWithManagedSession(opened.value, (session) =>
    capturePlanSnapshot(session, projectResult.value),
  );
  if (!snapshotResult.ok) {
    return err({ code: snapshotResult.error.code, message: snapshotResult.error.message });
  }

  const snapshot = snapshotResult.value;
  const plan = buildRefactorPlan({
    dependencyGraph: snapshot.dependencyGraph,
    unknowns: snapshot.unknowns,
    diagnostics: snapshot.diagnostics,
    architectureFitness: snapshot.architectureFitness,
    relatedTestFilesByFile: snapshot.relatedTestFilesByFile,
    ...(evolution !== undefined ? { evolution } : {}),
  });

  const limitations = [
    ...new Set([
      ...snapshot.unknowns.limitations,
      ...plan.limitations,
      ...snapshot.extraLimitations,
      ...(evolution?.limitations ?? []),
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
    return runMultiProjectPlan(ports, input, doctorReport, capturePlanSnapshot, evolution);
  }

  return runSingleProjectPlan(ports, input, doctorReport, evolution);
}
