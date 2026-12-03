import { openAnalysisSession } from "../modules/analysis/public.js";
import { applyVerifiedPatch, planVerifiedPatch } from "../modules/patching/public.js";
import {
  applyTransformPlan,
  planMoveSymbol,
  planRenameSymbol,
} from "../modules/refactoring/public.js";
import { createSandboxManager } from "../modules/sandbox/public.js";
import type { SandboxManagerOptions } from "../modules/sandbox/public.js";
import { runVerificationPipeline } from "../modules/verification/public.js";
import { inspectWorkspace } from "../modules/workspace/public.js";
import { createFileClientConfigStore } from "../platform/config/index.js";
import type { ClientPathEnvironment } from "../platform/config/index.js";
import { runControlledPackageOrProcess } from "../platform/process/packageManagerRunner.js";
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
import {
  createInMemoryEvidenceStore,
  runGetEvidence,
  runListEvidenceSummaries,
} from "../workflows/evidence/index.js";
import type {
  EvidenceError,
  EvidenceSummaryPage,
  GetEvidenceInput,
  InMemoryEvidenceStoreOptions,
  ListEvidenceSummaryInput,
  RefactorEvidenceRecord,
} from "../workflows/evidence/index.js";
import { executeSafeRefactorStep } from "../workflows/execute-safe-step/index.js";
import type {
  ExecuteSafeRefactorPorts,
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
} from "../workflows/execute-safe-step/index.js";
import {
  runFindReferences,
  runGetRefactorSlice,
  runListSymbols,
} from "../workflows/inspect-symbols/index.js";
import type {
  FindReferencesWorkflowInput,
  FindReferencesWorkflowReport,
  GetRefactorSliceWorkflowInput,
  GetRefactorSliceWorkflowReport,
  InspectSymbolsError,
  InspectSymbolsPorts,
  ListSymbolsWorkflowInput,
  ListSymbolsWorkflowReport,
} from "../workflows/inspect-symbols/index.js";
import { runPlanRefactor } from "../workflows/plan-refactor/index.js";
import type {
  PlanRefactorInput,
  PlanRefactorPorts,
  PlanRefactorReport,
  PlanWorkflowError,
} from "../workflows/plan-refactor/index.js";
import { runSetupClient } from "../workflows/setup/index.js";
import type { SetupClientInput, SetupClientReport } from "../workflows/setup/index.js";
import { runVerifyWorkspace } from "../workflows/verify-workspace/index.js";
import type {
  VerifyWorkflowError,
  VerifyWorkspaceInput,
  VerifyWorkspacePorts,
  VerifyWorkspaceReport,
} from "../workflows/verify-workspace/index.js";

export interface CreateApplicationOptions {
  readonly sandboxOptions?: SandboxManagerOptions;
  readonly evidenceStoreOptions?: InMemoryEvidenceStoreOptions;
  readonly clientConfigEnvironment?: ClientPathEnvironment;
}

export interface Application {
  doctorWorkspace(
    input: DoctorWorkspaceInput,
  ): Promise<Result<WorkspaceDoctorReport, WorkflowError>>;
  analyzeWorkspace(
    input: AnalyzeWorkspaceInput,
  ): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>>;
  listSymbols(
    input: ListSymbolsWorkflowInput,
  ): Promise<Result<ListSymbolsWorkflowReport, InspectSymbolsError>>;
  findReferences(
    input: FindReferencesWorkflowInput,
  ): Promise<Result<FindReferencesWorkflowReport, InspectSymbolsError>>;
  getRefactorSlice(
    input: GetRefactorSliceWorkflowInput,
  ): Promise<Result<GetRefactorSliceWorkflowReport, InspectSymbolsError>>;
  planRefactor(
    input: PlanRefactorInput,
  ): Promise<Result<PlanRefactorReport, PlanWorkflowError>>;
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

export function createApplication(options?: CreateApplicationOptions): Application {
  const sandboxManager = createSandboxManager(options?.sandboxOptions);
  const evidenceStore = createInMemoryEvidenceStore(options?.evidenceStoreOptions);
  const clientConfigStore = createFileClientConfigStore(options?.clientConfigEnvironment);

  const analyzePorts: AnalyzeWorkspacePorts = {
    inspectWorkspace,
    openAnalysisSession,
  };
  const inspectSymbolsPorts: InspectSymbolsPorts = {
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
  const safeRefactorPorts: ExecuteSafeRefactorPorts = {
    inspectWorkspace,
    openAnalysisSession,
    planMoveSymbol,
    planRenameSymbol,
    applyTransformPlan,
    planVerifiedPatch,
    applyVerifiedPatch,
    sandboxManager,
    runVerificationPipeline,
    evidenceStore,
    processRunner: {
      run: (request) => runControlledPackageOrProcess(request),
    },
  };

  return {
    doctorWorkspace: (input) => runDoctorWorkspace(analyzePorts, input),
    analyzeWorkspace: (input) => runAnalyzeWorkspace(analyzePorts, input),
    listSymbols: (input) => runListSymbols(inspectSymbolsPorts, input),
    findReferences: (input) => runFindReferences(inspectSymbolsPorts, input),
    getRefactorSlice: (input) => runGetRefactorSlice(inspectSymbolsPorts, input),
    planRefactor: (input) => runPlanRefactor(planPorts, input),
    verifyWorkspace: (input) => runVerifyWorkspace(verifyPorts, input),
    executeSafeRefactorStep: (input) => executeSafeRefactorStep(safeRefactorPorts, input),
    getEvidence: (input) => runGetEvidence(evidenceStore, input),
    listEvidenceSummaries: (input) => runListEvidenceSummaries(evidenceStore, input),
    setupClient: (input) => runSetupClient(clientConfigStore, input),
  };
}
