import type { ProjectUnitDescriptor } from "../languages/contracts/public.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTypeScriptPatchSupport,
  createTypeScriptProjectDetector,
  createTypeScriptVerificationSupport,
} from "../languages/typescript/public.js";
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
import type { ProjectTestCommandResolverPort } from "../modules/verification/public.js";
import { inspectWorkspace } from "../modules/workspace/public.js";
import { createFileClientConfigStore } from "../platform/config/index.js";
import type { ClientPathEnvironment } from "../platform/config/index.js";
import { runControlledPackageOrProcess } from "../platform/process/packageManagerRunner.js";
import type { StateDirectoryEnvironment } from "../platform/storage/index.js";
import { formatProjectUnitId } from "../shared/languageId.js";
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
import { runGetEvidence, runListEvidenceSummaries } from "../workflows/evidence/index.js";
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
import {
  runSafeRollback,
  runSandboxRecover,
  runSandboxStatus,
} from "../workflows/sandbox-maintenance/index.js";
import type {
  SafeRollbackInput,
  SafeRollbackPorts,
  SafeRollbackReport,
  SandboxMaintenanceError,
  SandboxMaintenancePorts,
  SandboxRecoverInput,
  SandboxRecoverWorkflowReport,
  SandboxStatusInput,
  SandboxStatusReport,
} from "../workflows/sandbox-maintenance/index.js";
import { runSetupClient } from "../workflows/setup/index.js";
import type { SetupClientInput, SetupClientReport } from "../workflows/setup/index.js";
import { runVerifyWorkspace } from "../workflows/verify-workspace/index.js";
import type {
  VerifyWorkflowError,
  VerifyWorkspaceInput,
  VerifyWorkspacePorts,
  VerifyWorkspaceReport,
} from "../workflows/verify-workspace/index.js";
import { createStorageBackends } from "./createStorageBackends.js";
import type { ApplicationStorageMode } from "./createStorageBackends.js";

export type { ApplicationStorageMode } from "./createStorageBackends.js";

export interface CreateApplicationOptions {
  readonly storageMode?: ApplicationStorageMode;
  readonly stateRoot?: string;
  readonly storageEnvironment?: StateDirectoryEnvironment;
  readonly maxEvidenceEntries?: number;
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
  setupClient(input: SetupClientInput): SetupClientReport;
}

function createDefaultTypeScriptUnit(): ProjectUnitDescriptor {
  const projectIdResult = formatProjectUnitId({
    languageId: TYPESCRIPT_LANGUAGE_ID,
    rootPath: ".",
  });
  if (!projectIdResult.ok) {
    throw new Error(projectIdResult.error.message);
  }
  return {
    projectId: projectIdResult.value,
    language: TYPESCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    displayName: "TypeScript (root)",
    rootPath: ".",
    configFiles: [],
    sourceRoots: ["."],
    manifestPath: null,
    graphGranularity: "file",
  };
}

function createTypeScriptBasePorts() {
  const projectDetectors = [createTypeScriptProjectDetector()];
  const syntaxSupport = createTypeScriptPatchSupport();
  const verificationSupport = createTypeScriptVerificationSupport();
  const defaultUnit = createDefaultTypeScriptUnit();
  const testCommandResolver: ProjectTestCommandResolverPort = ({
    workspaceRootAbs,
    projectRootAbs,
  }) =>
    verificationSupport.resolveTestCommand({
      workspaceRootAbs,
      projectRootAbs,
      projectUnit: defaultUnit,
    });
  const lockBehaviorTestRequirement =
    verificationSupport.describeLockBehaviorTestRequirement(defaultUnit);
  const inspectWorkspaceWithDetectors = (input: Parameters<typeof inspectWorkspace>[0]) =>
    inspectWorkspace({ ...input, projectDetectors: input.projectDetectors ?? projectDetectors });
  return {
    syntaxSupport,
    testCommandResolver,
    lockBehaviorTestRequirement,
    inspectWorkspaceWithDetectors,
  };
}

export function createApplication(options?: CreateApplicationOptions): Application {
  const { evidenceStore, repoWriteLock } = createStorageBackends(options);
  const sandboxManager = createSandboxManager({ ...options?.sandboxOptions, repoWriteLock });
  const clientConfigStore = createFileClientConfigStore(options?.clientConfigEnvironment);
  const tsPorts = createTypeScriptBasePorts();
  const inspectWs = tsPorts.inspectWorkspaceWithDetectors;

  const analyzePorts: AnalyzeWorkspacePorts = { inspectWorkspace: inspectWs, openAnalysisSession };
  const inspectSymbolsPorts: InspectSymbolsPorts = {
    inspectWorkspace: inspectWs,
    openAnalysisSession,
  };
  const planPorts: PlanRefactorPorts = { inspectWorkspace: inspectWs, openAnalysisSession };
  const verifyPorts: VerifyWorkspacePorts = {
    inspectWorkspace: inspectWs,
    openAnalysisSession,
    runVerificationPipeline,
    testCommandResolver: tsPorts.testCommandResolver,
  };
  const safeRefactorPorts: ExecuteSafeRefactorPorts = {
    inspectWorkspace: inspectWs,
    openAnalysisSession,
    planMoveSymbol,
    planRenameSymbol,
    applyTransformPlan,
    planVerifiedPatch,
    applyVerifiedPatch,
    syntaxSupport: tsPorts.syntaxSupport,
    testCommandResolver: tsPorts.testCommandResolver,
    lockBehaviorTestRequirement: tsPorts.lockBehaviorTestRequirement,
    sandboxManager,
    runVerificationPipeline,
    evidenceStore,
    processRunner: { run: (request) => runControlledPackageOrProcess(request) },
  };
  const maintenancePorts: SandboxMaintenancePorts = {
    inspectWorkspace: inspectWs,
    sandboxManager,
  };
  const rollbackPorts: SafeRollbackPorts = {
    inspectWorkspace: inspectWs,
    sandboxManager,
    evidenceStore,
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
    sandboxStatus: (input) => runSandboxStatus(maintenancePorts, input),
    sandboxRecover: (input) => runSandboxRecover(maintenancePorts, input),
    safeRollback: (input) => runSafeRollback(rollbackPorts, input),
    setupClient: (input) => runSetupClient(clientConfigStore, input),
  };
}
