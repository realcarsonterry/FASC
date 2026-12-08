import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { buildRefactorPlan } from "../../modules/analysis/public.js";
import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  DependencyGraphReport,
  EvolutionEvidenceReport,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { mergePlanArtifacts, mergeUnknownSummaries } from "./planReportMerger.js";
import type { PlanAnalysisSessionPort, PlanRefactorPorts } from "./ports.js";
import type {
  PlanRefactorInput,
  PlanRefactorReport,
  PlanWorkflowError,
  ProjectUnitPlanEntry,
  WorkspacePlanSummary,
} from "./types.js";

const EMPTY_CONTRACTS: ContractDiscoveryReport = {
  assets: [],
  impactLinks: [],
  unknowns: [],
  limitations: [],
};

export interface PlanSnapshotData {
  readonly dependencyGraph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly diagnostics: TypeDiagnosticsReport;
  readonly architectureFitness: ArchitectureFitnessSnapshot;
  readonly relatedTestFilesByFile: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly extraLimitations: readonly string[];
}

export type CapturePlanSnapshotFn = (
  session: PlanAnalysisSessionPort,
  projectUnit: ProjectUnitDescriptor,
) => Promise<Result<PlanSnapshotData, AnalysisError>>;

async function runManagedPlanSession<T>(
  session: PlanAnalysisSessionPort,
  work: (active: PlanAnalysisSessionPort) => Promise<T>,
): Promise<T> {
  let primaryFailed = false;
  try {
    return await work(session);
  } catch (error: unknown) {
    primaryFailed = true;
    throw error;
  } finally {
    try {
      await session.dispose();
    } catch (disposeErr: unknown) {
      if (!primaryFailed) throw disposeErr;
    }
  }
}

async function planIsolatedProject(
  ports: PlanRefactorPorts,
  targetPath: string,
  unit: ProjectUnitDescriptor,
  captureSnapshot: CapturePlanSnapshotFn,
  evolution: EvolutionEvidenceReport | undefined,
): Promise<ProjectUnitPlanEntry> {
  try {
    const opened = await ports.openAnalysisSession({ targetPath, projectUnit: unit });
    if (!opened.ok) {
      return {
        status: "error",
        projectId: unit.projectId,
        language: unit.language,
        rootPath: unit.rootPath,
        error: { code: opened.error.code, message: opened.error.message },
      };
    }

    const snapResult = await runManagedPlanSession(opened.value, (session) =>
      captureSnapshot(session, unit),
    );
    if (!snapResult.ok) {
      return {
        status: "error",
        projectId: unit.projectId,
        language: unit.language,
        rootPath: unit.rootPath,
        error: { code: snapResult.error.code, message: snapResult.error.message },
      };
    }

    const snap = snapResult.value;
    const plan = buildRefactorPlan({
      dependencyGraph: snap.dependencyGraph,
      unknowns: snap.unknowns,
      diagnostics: snap.diagnostics,
      architectureFitness: snap.architectureFitness,
      relatedTestFilesByFile: snap.relatedTestFilesByFile,
      ...(evolution !== undefined ? { evolution } : {}),
    });

    return {
      status: "ok",
      projectId: unit.projectId,
      language: unit.language,
      rootPath: unit.rootPath,
      dependencyGraphSummary: snap.dependencyGraph.summary,
      unknownsSummary: snap.unknowns.summary,
      diagnostics: snap.diagnostics,
      plan,
      limitations: [...new Set([...snap.unknowns.limitations, ...plan.limitations, ...snap.extraLimitations])],
    };
  } catch (error: unknown) {
    return {
      status: "error",
      projectId: unit.projectId,
      language: unit.language,
      rootPath: unit.rootPath,
      error: {
        code: "ANALYSIS_FAILED",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

export async function runMultiProjectPlan(
  ports: PlanRefactorPorts,
  input: PlanRefactorInput,
  doctorReport: WorkspaceDoctorReport,
  captureSnapshot: CapturePlanSnapshotFn,
  evolution?: EvolutionEvidenceReport,
): Promise<Result<PlanRefactorReport, PlanWorkflowError>> {
  const projects = doctorReport.descriptor.projects;
  const byProject: ProjectUnitPlanEntry[] = [];
  for (const unit of projects) {
    byProject.push(await planIsolatedProject(ports, input.targetPath, unit, captureSnapshot, evolution));
  }

  let contractSummary: ContractDiscoveryReport = EMPTY_CONTRACTS;
  if (ports.discoverContracts !== undefined) {
    const discovered = await ports.discoverContracts({
      workspaceRootAbs: input.targetPath,
      projects,
    });
    if (!discovered.ok) {
      return err({ code: discovered.error.code, message: discovered.error.message });
    }
    contractSummary = discovered.value;
  }

  const unknownsSummary = mergeUnknownSummaries(byProject, contractSummary);
  const { depSummary, diagnostics, plan } = mergePlanArtifacts(byProject, contractSummary);
  const succeededProjects = byProject.filter((entry) => entry.status === "ok").length;
  const failedEntries = byProject.filter((entry) => entry.status === "error");

  const workspaceSummary: WorkspacePlanSummary = {
    totalProjects: byProject.length,
    succeededProjects,
    failedProjects: failedEntries.length,
    totalFiles: depSummary.fileCount,
    totalWorkOrders: plan.workOrders.length,
    contractAssetCount: contractSummary.assets.length,
    contractImpactLinkCount: contractSummary.impactLinks.length,
  };

  const limitations = new Set<string>([
    ...plan.limitations,
    ...contractSummary.limitations,
    ...(evolution?.limitations ?? []),
  ]);
  for (const entry of byProject) {
    if (entry.status === "ok") {
      for (const lim of entry.limitations) limitations.add(lim);
    } else {
      limitations.add(
        `Project unit '${entry.projectId}' failed isolated planning (${entry.error.code}): ${entry.error.message}`,
      );
    }
  }

  return ok({
    schemaVersion: "1.0",
    projectScope: "workspace",
    workspace: doctorReport.descriptor,
    health: { status: doctorReport.status, checks: doctorReport.checks },
    dependencyGraphSummary: depSummary,
    unknownsSummary,
    diagnostics,
    plan,
    workspaceSummary,
    byProject,
    contractSummary,
    limitations: [...limitations],
  });
}
