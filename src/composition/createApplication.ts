import { openAnalysisSession } from "../modules/analysis/public.js";
import { inspectWorkspace } from "../modules/workspace/public.js";
import type { Result } from "../shared/result.js";
import {
  runAnalyzeWorkspace,
  runDoctorWorkspace,
} from "../workflows/analyze-workspace/index.js";
import type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspacePorts,
  AnalyzeWorkspaceReport,
  DoctorWorkspaceInput,
  WorkflowError,
  WorkspaceDoctorReport,
} from "../workflows/analyze-workspace/index.js";

export interface Application {
  doctorWorkspace(
    input: DoctorWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkflowError>>;
  analyzeWorkspace(
    input: AnalyzeWorkspaceInput,
  ): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>>;
}

export function createApplication(): Application {
  const ports: AnalyzeWorkspacePorts = {
    inspectWorkspace,
    openAnalysisSession,
  };

  return {
    doctorWorkspace: (input) => runDoctorWorkspace(ports, input),
    analyzeWorkspace: (input) => runAnalyzeWorkspace(ports, input),
  };
}
