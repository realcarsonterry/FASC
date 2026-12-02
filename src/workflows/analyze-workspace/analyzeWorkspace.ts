import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { AnalysisSessionPort, AnalyzeWorkspacePorts } from "./ports.js";
import type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspaceReport,
  WorkflowError,
} from "./types.js";

function executeWithManagedSession<T>(
  session: AnalysisSessionPort,
  work: (activeSession: AnalysisSessionPort) => T,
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
  if (doctorReport.descriptor.tsconfigPath === null) {
    return err({
      code: "TSCONFIG_NOT_FOUND",
      message: "Cannot analyze workspace without a readable tsconfig file.",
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

  const analysis = executeWithManagedSession(opened.value, (session) => ({
    dependencyGraph: session.analyzeDependencyGraph(),
    unknowns: session.scanUnknowns(),
  }));

  return ok({
    schemaVersion: "1.0",
    workspace: doctorReport.descriptor,
    health: {
      status: doctorReport.status,
      checks: doctorReport.checks,
    },
    dependencyGraph: analysis.dependencyGraph,
    unknowns: analysis.unknowns,
    limitations: analysis.unknowns.limitations,
  });
}
