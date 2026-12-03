import type { Result } from "../../shared/result.js";
import type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspaceReport,
  DoctorWorkspaceInput,
  WorkflowError,
  WorkspaceDoctorReport,
} from "../../workflows/analyze-workspace/index.js";
import type {
  EvidenceError,
  EvidenceSummaryPage,
  GetEvidenceInput,
  ListEvidenceSummaryInput,
  RefactorEvidenceRecord,
} from "../../workflows/evidence/index.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
} from "../../workflows/execute-safe-step/index.js";
import type {
  GetRefactorSliceWorkflowInput,
  GetRefactorSliceWorkflowReport,
  InspectSymbolsError,
} from "../../workflows/inspect-symbols/index.js";
import type {
  PlanRefactorInput,
  PlanRefactorReport,
  PlanWorkflowError,
} from "../../workflows/plan-refactor/index.js";
import type { SetupClientInput, SetupClientReport } from "../../workflows/setup/index.js";
import type {
  VerifyWorkflowError,
  VerifyWorkspaceInput,
  VerifyWorkspaceReport,
} from "../../workflows/verify-workspace/index.js";

export const EXIT_OK = 0;
export const EXIT_OPERATIONAL_ERROR = 1;
export const EXIT_USAGE_ERROR = 2;

export interface CliApplication {
  doctorWorkspace(
    input: DoctorWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkflowError>>;
  analyzeWorkspace(
    input: AnalyzeWorkspaceInput,
  ): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>>;
  planRefactor(
    input: PlanRefactorInput,
  ): Promise<Result<PlanRefactorReport, PlanWorkflowError>>;
  getRefactorSlice(
    input: GetRefactorSliceWorkflowInput,
  ): Promise<Result<GetRefactorSliceWorkflowReport, InspectSymbolsError>>;
  verifyWorkspace(
    input: VerifyWorkspaceInput,
  ): Promise<Result<VerifyWorkspaceReport, VerifyWorkflowError>>;
  executeSafeRefactorStep(
    input: ExecuteSafeRefactorStepInput,
  ): Promise<SafeRefactorOutcome>;
  getEvidence(
    input: GetEvidenceInput,
  ): Result<RefactorEvidenceRecord, EvidenceError>;
  listEvidenceSummaries(
    input?: ListEvidenceSummaryInput,
  ): Result<EvidenceSummaryPage, EvidenceError>;
  setupClient(input: SetupClientInput): SetupClientReport;
}

export interface CliIo {
  writeStdout(text: string): void;
  writeStderr(text: string): void;
}

export interface CliCommandHooks {
  serveMcp?(): Promise<number>;
}
