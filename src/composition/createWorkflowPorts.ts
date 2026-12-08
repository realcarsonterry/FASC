import type { ProjectUnitDescriptor } from "../languages/contracts/public.js";
import type { LanguageRegistry } from "../languages/registry/public.js";
import { openAnalysisSession } from "../modules/analysis/public.js";
import type { AnalysisError, AnalysisSession } from "../modules/analysis/public.js";
import { discoverWorkspaceContracts } from "../modules/contracts/public.js";
import { applyVerifiedPatch, planVerifiedPatch } from "../modules/patching/public.js";
import type { SandboxManager } from "../modules/sandbox/public.js";
import { runVerificationPipeline } from "../modules/verification/public.js";
import { inspectWorkspace } from "../modules/workspace/public.js";
import type { InspectWorkspaceInput } from "../modules/workspace/public.js";
import { runControlledPackageOrProcess } from "../platform/process/packageManagerRunner.js";
import { err } from "../shared/result.js";
import type { Result } from "../shared/result.js";
import type { AnalyzeWorkspacePorts } from "../workflows/analyze-workspace/index.js";
import type { EvidenceStorePort } from "../workflows/evidence/index.js";
import type { ExecuteSafeRefactorPorts } from "../workflows/execute-safe-step/index.js";
import type { InspectSymbolsPorts } from "../workflows/inspect-symbols/index.js";
import type { PlanRefactorPorts } from "../workflows/plan-refactor/index.js";
import type {
  SafeRollbackPorts,
  SandboxMaintenancePorts,
} from "../workflows/sandbox-maintenance/index.js";
import type { VerifyWorkspacePorts } from "../workflows/verify-workspace/index.js";

export interface CreateWorkflowPortsInput {
  readonly registry: LanguageRegistry;
  readonly sandboxManager: SandboxManager;
  readonly evidenceStore: EvidenceStorePort;
}

export interface WiredWorkflowPorts {
  readonly analyzePorts: AnalyzeWorkspacePorts;
  readonly inspectSymbolsPorts: InspectSymbolsPorts;
  readonly planPorts: PlanRefactorPorts;
  readonly verifyPorts: VerifyWorkspacePorts;
  readonly safeRefactorPorts: ExecuteSafeRefactorPorts;
  readonly maintenancePorts: SandboxMaintenancePorts;
  readonly rollbackPorts: SafeRollbackPorts;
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
  };
}

export function createWorkflowPorts(input: CreateWorkflowPortsInput): WiredWorkflowPorts {
  const { registry, sandboxManager, evidenceStore } = input;
  const adapters = registry.listAdapters();
  const projectDetectors = adapters.map((adapter) => adapter.detector);
  const fallbackEmptyToTsconfigNotFound =
    adapters.length === 1 && adapters[0]?.languageId === "typescript";

  const inspectWs = (req: InspectWorkspaceInput) =>
    inspectWorkspace({ ...req, projectDetectors: req.projectDetectors ?? projectDetectors });
  const openSession = createRegistrySessionOpener(registry);
  const langAccessors = createLanguagePortAccessors(registry);
  const processRunner = {
    run: (request: Parameters<typeof runControlledPackageOrProcess>[0]) =>
      runControlledPackageOrProcess(request),
  };

  return {
    analyzePorts: {
      inspectWorkspace: inspectWs,
      listCapabilityMatrices: () => registry.listCapabilityMatrices(),
      discoverContracts: discoverWorkspaceContracts,
      openAnalysisSession: openSession,
      fallbackEmptyToTsconfigNotFound,
    },
    inspectSymbolsPorts: {
      inspectWorkspace: inspectWs,
      openAnalysisSession: openSession,
      fallbackEmptyToTsconfigNotFound,
    },
    planPorts: {
      inspectWorkspace: inspectWs,
      discoverContracts: discoverWorkspaceContracts,
      openAnalysisSession: openSession,
      fallbackEmptyToTsconfigNotFound,
    },
    verifyPorts: {
      inspectWorkspace: inspectWs,
      openAnalysisSession: openSession,
      runVerificationPipeline,
      getLanguageCapabilities: langAccessors.getLanguageCapabilities,
      getVerificationProvider: langAccessors.getVerificationProvider,
      processRunner,
      fallbackEmptyToTsconfigNotFound,
    },
    safeRefactorPorts: {
      inspectWorkspace: inspectWs,
      discoverContracts: discoverWorkspaceContracts,
      openAnalysisSession: openSession,
      ...langAccessors,
      planVerifiedPatch,
      applyVerifiedPatch,
      sandboxManager,
      runVerificationPipeline,
      evidenceStore,
      processRunner,
      fallbackEmptyToTsconfigNotFound,
    },
    maintenancePorts: {
      inspectWorkspace: inspectWs,
      sandboxManager,
    },
    rollbackPorts: {
      inspectWorkspace: inspectWs,
      sandboxManager,
      evidenceStore,
    },
  };
}
