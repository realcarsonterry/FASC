import crypto from "node:crypto";
import { createOpengrepExternalCheckProvider } from "../integrations/opengrep/public.js";
import type {
  ExternalCheckProviderPort,
  ProjectUnitDescriptor,
} from "../languages/contracts/public.js";
import type { LanguageRegistry } from "../languages/registry/public.js";
import { openAnalysisSession } from "../modules/analysis/public.js";
import type { AnalysisError, AnalysisSession } from "../modules/analysis/public.js";
import { discoverWorkspaceContracts } from "../modules/contracts/public.js";
import { applyVerifiedPatch, planVerifiedPatch } from "../modules/patching/public.js";
import type { SandboxManager } from "../modules/sandbox/public.js";
import { ingestSarifFiles } from "../modules/sarif/public.js";
import { runVerificationPipeline } from "../modules/verification/public.js";
import { inspectWorkspace } from "../modules/workspace/public.js";
import type { InspectWorkspaceInput } from "../modules/workspace/public.js";
import { createGitClient } from "../platform/git-cli/gitClient.js";
import { readFileFingerprintInsideBoundary } from "../platform/fs/atomicWrite.js";
import { inspectStaticTestManifest } from "../platform/fs/staticTestManifestProbe.js";
import { createWorkspaceBoundary } from "../platform/fs/workspaceBoundary.js";
import type { FsBoundaryError } from "../platform/fs/workspaceBoundary.js";
import { runControlledPackageOrProcess } from "../platform/process/packageManagerRunner.js";
import { err } from "../shared/result.js";
import type { Result } from "../shared/result.js";
import {
  createCandidateServicePortBindings,
  readHostPassEnvValuesForRedaction,
} from "./createCandidateServicePort.js";
import type { PatchFingerprintPort } from "../workflows/patch-fingerprint/index.js";
import type { PatchFingerprintError } from "../workflows/patch-fingerprint/index.js";
import type { AnalyzeWorkspacePorts } from "../workflows/analyze-workspace/index.js";
import type { AssessArchitecturePorts } from "../workflows/assess-architecture/index.js";
import type { EvidenceStorePort } from "../workflows/evidence/index.js";
import type { ExecuteSafeRefactorPorts } from "../workflows/execute-safe-step/index.js";
import type { InspectSymbolsPorts } from "../workflows/inspect-symbols/index.js";
import type { PlanRefactorPorts } from "../workflows/plan-refactor/index.js";
import type {
  SafeRollbackPorts,
  SandboxMaintenancePorts,
} from "../workflows/sandbox-maintenance/index.js";
import type { AnalysisSnapshotCachePort } from "../workflows/shared/analysisSnapshotCachePort.js";
import type { GitEvolutionPort } from "../workflows/shared/gitEvolutionPort.js";
import type { VerifyWorkspacePorts } from "../workflows/verify-workspace/index.js";

export interface CreateWorkflowPortsInput {
  readonly registry: LanguageRegistry;
  readonly sandboxManager: SandboxManager;
  readonly evidenceStore: EvidenceStorePort;
  readonly analysisSnapshotCache?: AnalysisSnapshotCachePort;
}

export interface WiredWorkflowPorts {
  readonly analyzePorts: AnalyzeWorkspacePorts;
  readonly assessPorts: AssessArchitecturePorts;
  readonly inspectSymbolsPorts: InspectSymbolsPorts;
  readonly planPorts: PlanRefactorPorts;
  readonly verifyPorts: VerifyWorkspacePorts;
  readonly safeRefactorPorts: ExecuteSafeRefactorPorts;
  readonly maintenancePorts: SandboxMaintenancePorts;
  readonly rollbackPorts: SafeRollbackPorts;
  readonly patchFingerprintPort: PatchFingerprintPort;
  /** Registry-wide digest of every adapter's language-owned fact-context fingerprint. */
  readonly analysisContextFingerprintDigest: string;
}

/**
 * Stable digest over every registered adapter's fact-context fingerprint. Two
 * compositions with different language context (for example different normalized Go
 * build conditions) must never share an in-memory read-cache entry.
 */
function deriveAnalysisContextFingerprintDigest(
  adapters: readonly { readonly languageId: string; readonly analysis: { readonly factContextFingerprint?: string } }[],
): string {
  const payload = adapters
    .map((adapter) => `${adapter.languageId}:${adapter.analysis.factContextFingerprint ?? ""}`)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .join("|");
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 16);
}

function mapBoundaryErrorToFingerprintError(error: FsBoundaryError): PatchFingerprintError {
  if (error.code === "FS_IO_ERROR") {
    return { code: "FS_READ_ERROR", message: error.message };
  }
  return { code: error.code, message: error.message };
}

/**
 * Read-only fingerprint port.
 *
 * Reuses the exact boundary + SHA-256 logic of the patch writer so a fingerprint
 * reported by `fasc patch fingerprint` is byte-identical to the one the patcher
 * verifies. Node error details are dropped because they embed host absolute paths.
 */
function createPatchFingerprintPort(): PatchFingerprintPort {
  return {
    readFingerprint: ({ workspaceRootPath, filePath }) => {
      const boundary = createWorkspaceBoundary(workspaceRootPath);
      if (!boundary.ok) {
        return err(mapBoundaryErrorToFingerprintError(boundary.error));
      }
      const read = readFileFingerprintInsideBoundary(boundary.value, filePath);
      if (!read.ok) {
        if (read.error.code === "FS_WRITE_ERROR") {
          return err({
            code: "FS_READ_ERROR",
            message: `Failed to read '${filePath}' inside the workspace.`,
          });
        }
        return err({ code: read.error.code, message: read.error.message });
      }
      return read;
    },
  };
}

function createRegistrySessionOpener(registry: LanguageRegistry) {
  return async (input: {
    readonly targetPath: string;
    readonly projectUnit: ProjectUnitDescriptor;
    readonly readonlyDependencyLookupRoots?: readonly string[];
  }): Promise<Result<AnalysisSession, AnalysisError>> => {
    const adapter = registry.getAdapter(input.projectUnit.language);
    if (adapter === null) {
      return err({
        code: "ANALYSIS_FAILED",
        message: `No language adapter is registered for '${input.projectUnit.language}'.`,
      });
    }
    return openAnalysisSession({
      workspaceRootAbs: input.targetPath,
      projectUnit: input.projectUnit,
      provider: adapter.analysis,
      ...(input.readonlyDependencyLookupRoots !== undefined
        ? { readonlyDependencyLookupRoots: input.readonlyDependencyLookupRoots }
        : {}),
    });
  };
}

function createLanguagePortAccessors(registry: LanguageRegistry) {
  const crossLanguageChecks: readonly ExternalCheckProviderPort[] = [
    createOpengrepExternalCheckProvider(),
  ];
  return {
    getLanguageCapabilities: (languageId: ProjectUnitDescriptor["language"]) =>
      registry.getAdapter(languageId)?.capabilities ?? null,
    getNativeTransformProvider: (languageId: ProjectUnitDescriptor["language"]) =>
      registry.getAdapter(languageId)?.nativeTransform ?? null,
    getSyntaxSupport: (languageId: ProjectUnitDescriptor["language"]) =>
      registry.getAdapter(languageId)?.syntaxAndPatch ?? null,
    getVerificationProvider: (languageId: ProjectUnitDescriptor["language"]) =>
      registry.getAdapter(languageId)?.verification ?? null,
    getWorktreeDependencyProvider: (languageId: ProjectUnitDescriptor["language"]) =>
      registry.getAdapter(languageId)?.worktreeDependency ?? null,
    getExternalCheckProviders: (languageId: ProjectUnitDescriptor["language"]) => [
      ...(registry.getAdapter(languageId)?.tier1Extensions?.externalChecks ?? []),
      ...crossLanguageChecks,
    ],
    getDeadCodeProvider: (languageId: ProjectUnitDescriptor["language"]) =>
      registry.getAdapter(languageId)?.tier1Extensions?.deadCode ?? null,
  };
}

function createGitEvolutionPort(): GitEvolutionPort {
  const gitClient = createGitClient();
  return {
    readCommitHistory: (workspaceRootAbs, opts) =>
      gitClient.readCommitHistorySummary(workspaceRootAbs, opts),
  };
}

const DEFAULT_PROCESS_RUNNER = {
  run: (request: Parameters<typeof runControlledPackageOrProcess>[0]) =>
    runControlledPackageOrProcess(request),
};

function createAnalysisContextFingerprintResolver(registry: LanguageRegistry) {
  return (projectUnit: ProjectUnitDescriptor): string | undefined =>
    registry.getAdapter(projectUnit.language)?.analysis.factContextFingerprint;
}

function createPreflightPlanBindings(
  langAccessors: ReturnType<typeof createLanguagePortAccessors>,
  openSession: ReturnType<typeof createRegistrySessionOpener>,
) {
  return {
    getLanguageCapabilities: langAccessors.getLanguageCapabilities,
    getVerificationProvider: langAccessors.getVerificationProvider,
    getWorktreeDependencyProvider: langAccessors.getWorktreeDependencyProvider,
    inspectStaticTestManifest,
    openPublicApiCheckSession: openSession,
  };
}

export function createWorkflowPorts(input: CreateWorkflowPortsInput): WiredWorkflowPorts {
  const { registry, sandboxManager, evidenceStore, analysisSnapshotCache } = input;
  const adapters = registry.listAdapters();
  const projectDetectors = adapters.map((adapter) => adapter.detector);
  const fallbackEmptyToTsconfigNotFound =
    adapters.length === 1 && adapters[0]?.languageId === "typescript";

  const inspectWs = (req: InspectWorkspaceInput) =>
    inspectWorkspace({ ...req, projectDetectors: req.projectDetectors ?? projectDetectors });
  const openSession = createRegistrySessionOpener(registry);
  const langAccessors = createLanguagePortAccessors(registry);
  const candidateServiceBindings = createCandidateServicePortBindings();
  const cacheOpt = analysisSnapshotCache !== undefined ? { analysisSnapshotCache } : {};
  const sharedReadPorts = {
    inspectWorkspace: inspectWs,
    openAnalysisSession: openSession,
    fallbackEmptyToTsconfigNotFound,
    analysisContextFingerprint: createAnalysisContextFingerprintResolver(registry),
  };

  return {
    analyzePorts: {
      ...sharedReadPorts,
      ...cacheOpt,
      ...createPreflightPlanBindings(langAccessors, openSession),
      listCapabilityMatrices: () => registry.listCapabilityMatrices(),
      discoverContracts: discoverWorkspaceContracts,
    },
    assessPorts: {
      ...sharedReadPorts,
      ...cacheOpt,
      discoverContracts: discoverWorkspaceContracts,
      gitEvolution: createGitEvolutionPort(),
      sarifIngestion: { ingestSarifFiles },
      getDeadCodeProvider: langAccessors.getDeadCodeProvider,
    },
    inspectSymbolsPorts: sharedReadPorts,
    planPorts: {
      ...sharedReadPorts,
      ...cacheOpt,
      discoverContracts: discoverWorkspaceContracts,
      gitEvolution: createGitEvolutionPort(),
      sarifIngestion: { ingestSarifFiles },
    },
    verifyPorts: {
      ...sharedReadPorts,
      runVerificationPipeline,
      getLanguageCapabilities: langAccessors.getLanguageCapabilities,
      getVerificationProvider: langAccessors.getVerificationProvider,
      processRunner: DEFAULT_PROCESS_RUNNER,
      ...candidateServiceBindings,
    },
    safeRefactorPorts: {
      ...sharedReadPorts,
      ...cacheOpt,
      discoverContracts: discoverWorkspaceContracts,
      ...langAccessors,
      planVerifiedPatch,
      applyVerifiedPatch,
      sandboxManager,
      runVerificationPipeline,
      evidenceStore,
      processRunner: DEFAULT_PROCESS_RUNNER,
      ...candidateServiceBindings,
      readPassEnvValuesForRedaction: readHostPassEnvValuesForRedaction,
    },
    maintenancePorts: { inspectWorkspace: inspectWs, sandboxManager },
    rollbackPorts: { inspectWorkspace: inspectWs, sandboxManager, evidenceStore, ...cacheOpt },
    patchFingerprintPort: createPatchFingerprintPort(),
    analysisContextFingerprintDigest: deriveAnalysisContextFingerprintDigest(adapters),
  };
}
