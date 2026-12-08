import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { buildRefactorPlan } from "../../modules/analysis/public.js";
import type {
  AnalysisError,
  ArchitectureFitnessSnapshot,
  DependencyGraphReport,
  EvolutionEvidenceReport,
  ExternalEvidenceFinding,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../modules/analysis/public.js";
import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { WorkspaceDoctorReport } from "../../modules/workspace/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { LoadedSarifEvidence } from "../shared/sarifIngestionPort.js";
import { mergePlanArtifacts, mergeUnknownSummaries } from "./planReportMerger.js";
import type { PlanRefactorPorts } from "./ports.js";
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

export type ResolvePlanSnapshotFn = (
  projectUnit: ProjectUnitDescriptor,
) => Promise<Result<PlanSnapshotData, AnalysisError>>;

function filterFindingsForProject(
  unit: ProjectUnitDescriptor,
  graph: DependencyGraphReport,
  allFindings: readonly ExternalEvidenceFinding[] | undefined,
): readonly ExternalEvidenceFinding[] | undefined {
  if (allFindings === undefined) return undefined;
  const graphFiles = new Set(graph.files.map((item) => item.path));
  const prefix = unit.rootPath !== "." ? `${unit.rootPath}/` : null;
  return allFindings.filter(
    (item) => graphFiles.has(item.file) || (prefix !== null && item.file.startsWith(prefix)),
  );
}

async function planIsolatedProject(
  unit: ProjectUnitDescriptor,
  resolveSnapshot: ResolvePlanSnapshotFn,
  evolution: EvolutionEvidenceReport | undefined,
  externalFindings: readonly ExternalEvidenceFinding[] | undefined,
): Promise<ProjectUnitPlanEntry> {
  try {
    const snapResult = await resolveSnapshot(unit);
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
    const projectFindings = filterFindingsForProject(unit, snap.dependencyGraph, externalFindings);
    const plan = buildRefactorPlan({
      dependencyGraph: snap.dependencyGraph,
      unknowns: snap.unknowns,
      diagnostics: snap.diagnostics,
      architectureFitness: snap.architectureFitness,
      relatedTestFilesByFile: snap.relatedTestFilesByFile,
      ...(evolution !== undefined ? { evolution } : {}),
      ...(projectFindings !== undefined && projectFindings.length > 0
        ? { externalFindings: projectFindings }
        : {}),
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

function collectMultiProjectLimitations(
  byProject: readonly ProjectUnitPlanEntry[],
  planLimitations: readonly string[],
  contractSummary: ContractDiscoveryReport,
  evolution: EvolutionEvidenceReport | undefined,
  sarifEvidence: LoadedSarifEvidence | undefined,
): readonly string[] {
  const limitations = new Set<string>([
    ...planLimitations,
    ...contractSummary.limitations,
    ...(evolution?.limitations ?? []),
    ...(sarifEvidence?.report.limitations ?? []),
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
  return [...limitations];
}

export async function runMultiProjectPlan(
  ports: PlanRefactorPorts,
  input: PlanRefactorInput,
  doctorReport: WorkspaceDoctorReport,
  resolveSnapshot: ResolvePlanSnapshotFn,
  evolution?: EvolutionEvidenceReport,
  sarifEvidence?: LoadedSarifEvidence,
): Promise<Result<PlanRefactorReport, PlanWorkflowError>> {
  const projects = doctorReport.descriptor.projects;
  const byProject: ProjectUnitPlanEntry[] = [];
  for (const unit of projects) {
    byProject.push(
      await planIsolatedProject(
        unit,
        resolveSnapshot,
        evolution,
        sarifEvidence?.externalFindings,
      ),
    );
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
  const failedProjects = byProject.length - succeededProjects;

  const workspaceSummary: WorkspacePlanSummary = {
    totalProjects: byProject.length,
    succeededProjects,
    failedProjects,
    totalFiles: depSummary.fileCount,
    totalWorkOrders: plan.workOrders.length,
    contractAssetCount: contractSummary.assets.length,
    contractImpactLinkCount: contractSummary.impactLinks.length,
  };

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
    limitations: collectMultiProjectLimitations(
      byProject,
      plan.limitations,
      contractSummary,
      evolution,
      sarifEvidence,
    ),
  });
}
