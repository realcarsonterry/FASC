import type { LanguageAdapter } from "../languages/contracts/public.js";
import { createSandboxManager } from "../modules/sandbox/public.js";
import type { SandboxManagerOptions } from "../modules/sandbox/public.js";
import { createFileClientConfigStore } from "../platform/config/index.js";
import type { ClientPathEnvironment } from "../platform/config/index.js";
import type { StateDirectoryEnvironment } from "../platform/storage/index.js";
import type { Result } from "../shared/result.js";
import {
  runAnalyzeWorkspace,
  runDiscoverWorkspace,
  runDoctorWorkspace,
} from "../workflows/analyze-workspace/index.js";
import type {
  AnalyzeWorkspaceInput,
  AnalyzeWorkspaceReport,
  DiscoverWorkspaceInput,
  DiscoverWorkspaceReport,
  DoctorWorkspaceInput,
  DoctorWorkspaceReport,
  WorkflowError,
} from "../workflows/analyze-workspace/index.js";
import { runAssessArchitecture } from "../workflows/assess-architecture/index.js";
import type {
  AssessArchitectureInput,
  AssessArchitectureReport,
  AssessWorkflowError,
} from "../workflows/assess-architecture/index.js";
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
  ListSymbolsWorkflowInput,
  ListSymbolsWorkflowReport,
} from "../workflows/inspect-symbols/index.js";
import { runPlanRefactor } from "../workflows/plan-refactor/index.js";
import type {
  PlanRefactorInput,
  PlanRefactorReport,
  PlanWorkflowError,
} from "../workflows/plan-refactor/index.js";
import { runReadPatchFingerprint } from "../workflows/patch-fingerprint/index.js";
import type {
  PatchFingerprintError,
  PatchFingerprintReport,
  ReadPatchFingerprintInput,
} from "../workflows/patch-fingerprint/index.js";
import {
  runSafeRollback,
  runSandboxRecover,
  runSandboxStatus,
} from "../workflows/sandbox-maintenance/index.js";
import type {
  SafeRollbackInput,
  SafeRollbackReport,
  SandboxMaintenanceError,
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
  VerifyWorkspaceReport,
} from "../workflows/verify-workspace/index.js";
import { buildManagedLanguageRegistry } from "./createLanguageAdapters.js";
import { createStorageBackends } from "./createStorageBackends.js";
import type { ApplicationStorageMode } from "./createStorageBackends.js";
import { createWorkflowPorts } from "./createWorkflowPorts.js";
import { readProductVersion } from "./productVersion.js";

export type { ApplicationStorageMode } from "./createStorageBackends.js";

export interface CreateApplicationOptions {
  readonly storageMode?: ApplicationStorageMode;
  readonly stateRoot?: string;
  readonly lockCoordinationRoot?: string;
  readonly storageEnvironment?: StateDirectoryEnvironment;
  readonly maxEvidenceEntries?: number;
  readonly sandboxOptions?: SandboxManagerOptions;
  readonly evidenceStoreOptions?: InMemoryEvidenceStoreOptions;
  readonly clientConfigEnvironment?: ClientPathEnvironment;
  readonly languageAdapters?: readonly LanguageAdapter[];
}

export interface Application {
  doctorWorkspace(input: DoctorWorkspaceInput): Promise<Result<DoctorWorkspaceReport, WorkflowError>>;
  discoverWorkspace(input: DiscoverWorkspaceInput): Promise<Result<DiscoverWorkspaceReport, WorkflowError>>;
  analyzeWorkspace(input: AnalyzeWorkspaceInput): Promise<Result<AnalyzeWorkspaceReport, WorkflowError>>;
  assessArchitecture(input: AssessArchitectureInput): Promise<Result<AssessArchitectureReport, AssessWorkflowError>>;
  listSymbols(input: ListSymbolsWorkflowInput): Promise<Result<ListSymbolsWorkflowReport, InspectSymbolsError>>;
  findReferences(input: FindReferencesWorkflowInput): Promise<Result<FindReferencesWorkflowReport, InspectSymbolsError>>;
  getRefactorSlice(input: GetRefactorSliceWorkflowInput): Promise<Result<GetRefactorSliceWorkflowReport, InspectSymbolsError>>;
  planRefactor(input: PlanRefactorInput): Promise<Result<PlanRefactorReport, PlanWorkflowError>>;
  verifyWorkspace(input: VerifyWorkspaceInput): Promise<Result<VerifyWorkspaceReport, VerifyWorkflowError>>;
  executeSafeRefactorStep(input: ExecuteSafeRefactorStepInput): Promise<SafeRefactorOutcome>;
  getEvidence(input: GetEvidenceInput): Promise<Result<RefactorEvidenceRecord, EvidenceError>>;
  listEvidenceSummaries(input?: ListEvidenceSummaryInput): Promise<Result<EvidenceSummaryPage, EvidenceError>>;
  sandboxStatus(input: SandboxStatusInput): Promise<Result<SandboxStatusReport, SandboxMaintenanceError>>;
  sandboxRecover(input: SandboxRecoverInput): Promise<Result<SandboxRecoverWorkflowReport, SandboxMaintenanceError>>;
  safeRollback(input: SafeRollbackInput): Promise<Result<SafeRollbackReport, SandboxMaintenanceError>>;
  readPatchFingerprint(input: ReadPatchFingerprintInput): Result<PatchFingerprintReport, PatchFingerprintError>;
  setupClient(input: SetupClientInput): SetupClientReport;
  /** Single product version injected from package.json. */
  readonly productVersion: string;
  /** Digest of every adapter's language-owned fact-context fingerprint (read-cache key part). */
  readonly analysisContextFingerprint: string;
  dispose(): Promise<void>;
}

export async function withOwnedApplication<TApp extends Pick<Application, "dispose">, TResult>(
  createApp: () => TApp,
  run: (app: TApp) => Promise<TResult>,
  onDisposeError?: (error: unknown) => void,
): Promise<TResult> {
  const app = createApp();
  try {
    return await run(app);
  } finally {
    try {
      await app.dispose();
    } catch (disposeError: unknown) {
      onDisposeError?.(disposeError);
    }
  }
}

export function createApplication(options?: CreateApplicationOptions): Application {
  const productVersion = readProductVersion();
  const { evidenceStore, repoWriteLock, analysisSnapshotCache } = createStorageBackends(options);
  const sandboxManager = createSandboxManager({ ...options?.sandboxOptions, repoWriteLock });
  const clientConfigStore = createFileClientConfigStore(options?.clientConfigEnvironment);
  const managedRegistry = buildManagedLanguageRegistry(
    options?.languageAdapters !== undefined ? { languageAdapters: options.languageAdapters } : undefined,
  );
  const ports = createWorkflowPorts({
    registry: managedRegistry.registry,
    sandboxManager,
    evidenceStore,
    analysisSnapshotCache,
  });
  let disposePromise: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    if (disposePromise === null) {
      disposePromise = managedRegistry.dispose();
    }
    return disposePromise;
  };

  return {
    doctorWorkspace: (input) => runDoctorWorkspace(ports.analyzePorts, input),
    discoverWorkspace: (input) => runDiscoverWorkspace(ports.analyzePorts, input),
    analyzeWorkspace: (input) => runAnalyzeWorkspace(ports.analyzePorts, input),
    assessArchitecture: (input) => runAssessArchitecture(ports.assessPorts, input),
    listSymbols: (input) => runListSymbols(ports.inspectSymbolsPorts, input),
    findReferences: (input) => runFindReferences(ports.inspectSymbolsPorts, input),
    getRefactorSlice: (input) => runGetRefactorSlice(ports.inspectSymbolsPorts, input),
    planRefactor: (input) => runPlanRefactor(ports.planPorts, input),
    verifyWorkspace: (input) => runVerifyWorkspace(ports.verifyPorts, input),
    executeSafeRefactorStep: (input) => executeSafeRefactorStep(ports.safeRefactorPorts, input),
    getEvidence: (input) => runGetEvidence(evidenceStore, input),
    listEvidenceSummaries: (input) => runListEvidenceSummaries(evidenceStore, input),
    sandboxStatus: (input) => runSandboxStatus(ports.maintenancePorts, input),
    sandboxRecover: (input) => runSandboxRecover(ports.maintenancePorts, input),
    safeRollback: (input) => runSafeRollback(ports.rollbackPorts, input),
    readPatchFingerprint: (input) => runReadPatchFingerprint(ports.patchFingerprintPort, input),
    setupClient: (input) => runSetupClient(clientConfigStore, input),
    productVersion,
    analysisContextFingerprint: ports.analysisContextFingerprintDigest,
    dispose,
  };
}
