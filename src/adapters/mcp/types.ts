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
  FindReferencesWorkflowInput,
  FindReferencesWorkflowReport,
  GetRefactorSliceWorkflowInput,
  GetRefactorSliceWorkflowReport,
  InspectSymbolsError,
  ListSymbolsWorkflowInput,
  ListSymbolsWorkflowReport,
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
import type {
  SafeRollbackInput,
  SafeRollbackReport,
  SandboxMaintenanceError,
  SandboxRecoverInput,
  SandboxRecoverWorkflowReport,
  SandboxStatusInput,
  SandboxStatusReport,
} from "../../workflows/sandbox-maintenance/index.js";
import type { WorkspaceConcurrencyGuard } from "./concurrencyGuard.js";
import type { McpReadCache } from "./readCache.js";

export type McpToolErrorCode =
  | "INVALID_ARGUMENTS"
  | "WORKSPACE_BUSY"
  | "MAX_CONCURRENCY_EXCEEDED"
  | "REQUEST_CANCELLED"
  | "SERVER_SHUTTING_DOWN"
  | "UNEXPECTED_TOOL_ERROR";

export interface McpApplication {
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
  /** Product version injected from package.json via the composition root. */
  readonly productVersion?: string;
  /**
   * Digest of every language-owned fact-context fingerprint in the composition root.
   * The read cache must not serve an entry computed under a different language context.
   */
  readonly analysisContextFingerprint?: string;
}

export interface McpLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface McpServerOptions {
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly maxCacheEntries?: number;
  readonly maxConcurrentOperations?: number;
  readonly shutdownDrainTimeoutMs?: number;
  readonly logger?: McpLogger;
  readonly analysisContextFingerprint?: string;
}

export interface McpToolContext {
  readonly app: McpApplication;
  readonly readCache: McpReadCache;
  readonly guard: WorkspaceConcurrencyGuard;
  readonly logger: McpLogger;
  readonly analysisContextFingerprint?: string;
}
