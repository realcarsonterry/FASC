import type { Result } from "../../shared/result.js";
import type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspaceReport,
  DiscoverWorkspaceInput,
  DiscoverWorkspaceReport,
  DoctorWorkspaceInput,
  DoctorWorkspaceReport,
  WorkflowError,
} from "../../workflows/analyze-workspace/index.js";
import type {
  AssessArchitectureInput,
  AssessArchitectureReport,
  AssessWorkflowError,
} from "../../workflows/assess-architecture/index.js";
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
import type {
  PatchFingerprintError,
  PatchFingerprintReport,
  ReadPatchFingerprintInput,
} from "../../workflows/patch-fingerprint/index.js";
import type { SetupClientInput, SetupClientReport } from "../../workflows/setup/index.js";
import type {
  SafeRollbackInput,
  SafeRollbackReport,
  SandboxMaintenanceError,
  SandboxRecoverInput,
  SandboxRecoverWorkflowReport,
  SandboxStatusInput,
  SandboxStatusReport,
} from "../../workflows/sandbox-maintenance/index.js";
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
  ): Promise<Result<DoctorWorkspaceReport, WorkflowError>>;
  discoverWorkspace(
    input: DiscoverWorkspaceInput,
  ): Promise<Result<DiscoverWorkspaceReport, WorkflowError>>;
  analyzeWorkspace(
    input: AnalyzeWorkspaceInput,
  ): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>>;
  assessArchitecture(
    input: AssessArchitectureInput,
  ): Promise<Result<AssessArchitectureReport, AssessWorkflowError>>;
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
  ): Promise<Result<RefactorEvidenceRecord, EvidenceError>>;
  listEvidenceSummaries(
    input?: ListEvidenceSummaryInput,
  ): Promise<Result<EvidenceSummaryPage, EvidenceError>>;
  sandboxStatus(
    input: SandboxStatusInput,
  ): Promise<Result<SandboxStatusReport, SandboxMaintenanceError>>;
  sandboxRecover(
    input: SandboxRecoverInput,
  ): Promise<Result<SandboxRecoverWorkflowReport, SandboxMaintenanceError>>;
  safeRollback(
    input: SafeRollbackInput,
  ): Promise<Result<SafeRollbackReport, SandboxMaintenanceError>>;
  readPatchFingerprint(
    input: ReadPatchFingerprintInput,
  ): Result<PatchFingerprintReport, PatchFingerprintError>;
  setupClient(input: SetupClientInput): SetupClientReport;
  readonly productVersion?: string;
}

export interface CliIo {
  writeStdout(text: string): void;
  writeStderr(text: string): void;
}

export interface CliCommandHooks {
  serveMcp?(): Promise<number>;
}
