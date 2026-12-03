import { buildRefactorPlan } from "../../modules/analysis/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { PlanAnalysisSessionPort, PlanRefactorPorts } from "./ports.js";
import type {
  PlanRefactorInput,
  PlanRefactorReport,
  PlanWorkflowError,
} from "./types.js";

function executeWithManagedSession<T>(
  session: PlanAnalysisSessionPort,
  work: (activeSession: PlanAnalysisSessionPort) => T,
): T {
  let hasPrimaryError = false;
  try {
    return work(session);
  } catch (error: unknown) {
    hasPrimaryError = true;
    throw error;
  } finally {
    try {
      session.dispose();
    } catch (disposeError: unknown) {
      if (!hasPrimaryError) {
        throw disposeError;
      }
    }
  }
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
    return err({
      code: workspaceResult.error.code,
      message: workspaceResult.error.message,
    });
  }

  const doctorReport = workspaceResult.value;
  if (doctorReport.descriptor.tsconfigPath === null) {
    return err({
      code: "TSCONFIG_NOT_FOUND",
      message: "Cannot plan refactoring without a readable tsconfig file.",
    });
  }

  const opened = ports.openAnalysisSession({
    targetPath: input.targetPath,
    tsconfigPath: doctorReport.descriptor.tsconfigPath,
  });
  if (!opened.ok) {
    return err({
      code: opened.error.code,
      message: opened.error.message,
    });
  }

  const snapshot = executeWithManagedSession(opened.value, (session) => {
    const dependencyGraph = session.analyzeDependencyGraph();
    return {
      dependencyGraph,
      unknowns: session.scanUnknowns(),
      diagnostics: session.collectTypeDiagnostics(),
      architectureFitness: session.captureArchitectureFitness(dependencyGraph),
      relatedTestFilesByFile: session.discoverRelatedTests(dependencyGraph),
    };
  });

  const plan = buildRefactorPlan({
    dependencyGraph: snapshot.dependencyGraph,
    unknowns: snapshot.unknowns,
    diagnostics: snapshot.diagnostics,
    architectureFitness: snapshot.architectureFitness,
    relatedTestFilesByFile: snapshot.relatedTestFilesByFile,
  });

  const limitations = [...new Set([...snapshot.unknowns.limitations, ...plan.limitations])];

  return ok({
    schemaVersion: "1.0",
    workspace: doctorReport.descriptor,
    health: {
      status: doctorReport.status,
      checks: doctorReport.checks,
    },
    dependencyGraphSummary: snapshot.dependencyGraph.summary,
    unknownsSummary: snapshot.unknowns.summary,
    diagnostics: snapshot.diagnostics,
    plan,
    limitations,
  });
}
