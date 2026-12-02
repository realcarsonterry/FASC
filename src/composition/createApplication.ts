import { openAnalysisSession } from "../modules/analysis/public.js";
import { runVerificationPipeline } from "../modules/verification/public.js";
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
import { runPlanRefactor } from "../workflows/plan-refactor/index.js";
import type {
  PlanRefactorInput,
  PlanRefactorPorts,
  PlanRefactorReport,
  PlanWorkflowError,
} from "../workflows/plan-refactor/index.js";
import { runVerifyWorkspace } from "../workflows/verify-workspace/index.js";
import type {
  VerifyWorkflowError,
  VerifyWorkspaceInput,
  VerifyWorkspacePorts,
  VerifyWorkspaceReport,
} from "../workflows/verify-workspace/index.js";

export interface Application {
  doctorWorkspace(
    input: DoctorWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkflowError>>;
  analyzeWorkspace(
    input: AnalyzeWorkspaceInput,
  ): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>>;
  planRefactor(
    input: PlanRefactorInput,
  ): Promise<Result<PlanRefactorReport, PlanWorkflowError>>;
  verifyWorkspace(
    input: VerifyWorkspaceInput,
  ): Promise<Result<VerifyWorkspaceReport, VerifyWorkflowError>>;
}

export function createApplication(): Application {
  const analyzePorts: AnalyzeWorkspacePorts = {
    inspectWorkspace,
    openAnalysisSession,
  };
  const planPorts: PlanRefactorPorts = {
    inspectWorkspace,
    openAnalysisSession,
  };
  const verifyPorts: VerifyWorkspacePorts = {
    inspectWorkspace,
    openAnalysisSession,
    runVerificationPipeline,
  };

  return {
    doctorWorkspace: (input) => runDoctorWorkspace(analyzePorts, input),
    analyzeWorkspace: (input) => runAnalyzeWorkspace(analyzePorts, input),
    planRefactor: (input) => runPlanRefactor(planPorts, input),
    verifyWorkspace: (input) => runVerifyWorkspace(verifyPorts, input),
  };
}
