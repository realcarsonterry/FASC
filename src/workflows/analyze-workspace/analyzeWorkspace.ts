import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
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

  const opened = await ports.openAnalysisSession({
    targetPath: input.targetPath,
    projectUnit: projectResult.value,
  });
  if (!opened.ok) {
    return err({ code: opened.error.code, message: opened.error.message });
  }

  const analysis = await executeWithManagedSession(opened.value, async (session) => {
    const graphResult = await session.analyzeDependencyGraph();
    if (!graphResult.ok) return graphResult;
    const unknownsResult = await session.scanUnknowns();
    if (!unknownsResult.ok) return unknownsResult;
    return ok({ dependencyGraph: graphResult.value, unknowns: unknownsResult.value });
  });
  if (!analysis.ok) {
    return err({ code: analysis.error.code, message: analysis.error.message });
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
