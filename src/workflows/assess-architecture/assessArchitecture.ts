import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import {
  assessArchitecture,
  computeEvolutionMetrics,
  computeModuleDependencyMap,
} from "../../modules/analysis/public.js";
import type {
  EvolutionHistoryInput,
  ExternalEvidenceFinding,
  SharedContractImpactSignal,
} from "../../modules/analysis/public.js";
import type { ContractDiscoveryReport } from "../../modules/contracts/public.js";
import type { ProjectRootPath } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { resolveProjectUnit } from "../shared/projectUnitResolver.js";
import { loadOptionalSarifEvidence } from "../shared/sarifIngestionPort.js";
import { collectOptionalDeadCodeEvidence } from "./assessDeadCodeRunner.js";
import type { CollectedDeadCodeEvidence } from "./assessDeadCodeRunner.js";
import {
  collectProjectAssessmentSnapshots,
  mergeCollectedSnapshots,
} from "./assessSnapshotCollector.js";
import type { AssessArchitecturePorts } from "./ports.js";
import type {
  AssessArchitectureInput,
  AssessArchitectureReport,
  AssessWorkflowError,
} from "./types.js";

async function readEvolutionHistory(
  ports: AssessArchitecturePorts,
  input: AssessArchitectureInput,
): Promise<EvolutionHistoryInput> {
  if (ports.gitEvolution === undefined) {
    return {
      available: false,
      degradedReason: "GIT_HISTORY_UNAVAILABLE",
      degradedDetail: "Git evolution port is not configured.",
      windowDays: input.sinceDays ?? 90,
      maxCommits: 500,
      scannedCommitCount: 0,
      changes: [],
    };
  }
  return ports.gitEvolution.readCommitHistory(input.targetPath, {
    ...(input.sinceDays !== undefined ? { sinceDays: input.sinceDays } : {}),
  });
}

function collectSourceRoots(units: readonly ProjectUnitDescriptor[]): readonly WorkspacePath[] {
  const roots = new Set<WorkspacePath>();
  for (const unit of units) {
    for (const sr of unit.sourceRoots) {
      if (sr !== "." && sr !== unit.rootPath) roots.add(sr);
    }
  }
  return [...roots];
}

function resolveTargetUnits(
  allProjects: readonly ProjectUnitDescriptor[],
  input: AssessArchitectureInput,
  fallbackEmptyToTsconfigNotFound: boolean,
): Result<{ readonly units: readonly ProjectUnitDescriptor[]; readonly isWorkspaceScope: boolean }, AssessWorkflowError> {
  const isWorkspaceScope =
    input.projectId === undefined && input.tsconfigPath === undefined && allProjects.length >= 2;
  if (isWorkspaceScope) return ok({ units: allProjects, isWorkspaceScope: true });
  const resolved = resolveProjectUnit(
    allProjects,
    {
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    },
    { fallbackEmptyToTsconfigNotFound },
  );
  if (!resolved.ok) return err({ code: resolved.error.code, message: resolved.error.message });
  return ok({ units: [resolved.value], isWorkspaceScope: false });
}

async function discoverOptionalContracts(
  ports: AssessArchitecturePorts,
  targetPath: string,
  allProjects: readonly ProjectUnitDescriptor[],
): Promise<Result<ContractDiscoveryReport | undefined, AssessWorkflowError>> {
  if (ports.discoverContracts === undefined || allProjects.length === 0) return ok(undefined);
  const discovered = await ports.discoverContracts({ workspaceRootAbs: targetPath, projects: allProjects });
  return discovered.ok ? ok(discovered.value) : err({ code: discovered.error.code, message: discovered.error.message });
}

function mapContractSignals(contractSummary: ContractDiscoveryReport | undefined): readonly SharedContractImpactSignal[] {
  return (contractSummary?.impactLinks ?? []).map((l) => ({
    assetPath: l.assetPath,
    assetKind: l.assetKind,
    projectId: l.projectId,
    file: l.file,
    confidence: l.confidence,
    matchedSymbol: l.matchedSymbol,
  }));
}

function scopeExternalFindings(
  findings: readonly ExternalEvidenceFinding[] | undefined,
  targetUnits: readonly ProjectUnitDescriptor[],
  isWorkspaceScope: boolean,
  graphFiles: ReadonlySet<WorkspacePath>,
): readonly ExternalEvidenceFinding[] | undefined {
  if (findings === undefined) return undefined;
  const singleRoot = !isWorkspaceScope && targetUnits.length === 1 ? targetUnits[0]?.rootPath : undefined;
  if (singleRoot === undefined || singleRoot === ".") return findings;
  const prefix = `${singleRoot}/`;
  return findings.filter((item) => graphFiles.has(item.file) || item.file.startsWith(prefix));
}

function assembleAssessReport(params: {
  readonly merged: ReturnType<typeof mergeCollectedSnapshots>;
  readonly evolution: ReturnType<typeof computeEvolutionMetrics>;
  readonly targetUnits: readonly ProjectUnitDescriptor[];
  readonly isWorkspaceScope: boolean;
  readonly moduleDepth?: number;
  readonly contractSummary: ContractDiscoveryReport | undefined;
  readonly sarifFindings: readonly ExternalEvidenceFinding[] | undefined;
  readonly sarifLimitations: readonly string[];
  readonly deadCode: CollectedDeadCodeEvidence | undefined;
  readonly extraLimitations: readonly string[];
}): {
  readonly moduleDependencies: ReturnType<typeof computeModuleDependencyMap>;
  readonly assessment: ReturnType<typeof assessArchitecture>;
  readonly limitations: readonly string[];
} {
  const projectRoots: readonly ProjectRootPath[] = params.targetUnits.map((u) => u.rootPath);
  const moduleDependencies = computeModuleDependencyMap({
    files: params.merged.graph.files,
    edges: params.merged.graph.edges,
    projectRoots,
    sourceRoots: collectSourceRoots(params.targetUnits),
    ...(params.moduleDepth !== undefined ? { moduleDepth: params.moduleDepth } : {}),
  });
  const graphFileSet = new Set(params.merged.graph.files.map((item) => item.path));
  const externalFindings = scopeExternalFindings(
    params.sarifFindings,
    params.targetUnits,
    params.isWorkspaceScope,
    graphFileSet,
  );
  const assessment = assessArchitecture({
    dependencyGraph: params.merged.graph,
    unknowns: params.merged.unknowns,
    architectureFitness: params.merged.fitness,
    relatedTestFilesByFile: params.merged.relatedTests,
    evolution: params.evolution,
    moduleDependencies,
    contractImpacts: mapContractSignals(params.contractSummary),
    projectByFile: params.merged.projectByFile,
    ...(externalFindings !== undefined ? { externalFindings } : {}),
    ...(params.deadCode !== undefined ? { deadCodeFindings: params.deadCode.findings } : {}),
  });
  const limitations = [
    ...new Set([
      ...assessment.limitations,
      ...(params.contractSummary?.limitations ?? []),
      ...params.sarifLimitations,
      ...(params.deadCode?.limitations ?? []),
      ...params.extraLimitations,
    ]),
  ];
  return { moduleDependencies, assessment, limitations };
}

export async function runAssessArchitecture(
  ports: AssessArchitecturePorts,
  input: AssessArchitectureInput,
): Promise<Result<AssessArchitectureReport, AssessWorkflowError>> {
  const wsResult = await ports.inspectWorkspace(
    input.tsconfigPath !== undefined
      ? { targetPath: input.targetPath, tsconfigPath: input.tsconfigPath }
      : { targetPath: input.targetPath },
  );
  if (!wsResult.ok) return err({ code: wsResult.error.code, message: wsResult.error.message });
  const doctorReport = wsResult.value;
  const allProjects = doctorReport.descriptor.projects;

  const targetRes = resolveTargetUnits(allProjects, input, ports.fallbackEmptyToTsconfigNotFound ?? true);
  if (!targetRes.ok) return targetRes;
  const { units: targetUnits, isWorkspaceScope } = targetRes.value;

  const sarifRes = await loadOptionalSarifEvidence(ports.sarifIngestion, input.targetPath, input.sarifPaths);
  if (!sarifRes.ok) return err({ code: sarifRes.error.code, message: sarifRes.error.message });

  const collectedRes = await collectProjectAssessmentSnapshots(
    ports,
    input.targetPath,
    doctorReport.descriptor,
    targetUnits,
    isWorkspaceScope,
  );
  if (!collectedRes.ok) return collectedRes;

  const contractRes = await discoverOptionalContracts(ports, input.targetPath, allProjects);
  if (!contractRes.ok) return contractRes;

  const merged = mergeCollectedSnapshots(collectedRes.value.snapshots, contractRes.value);
  const evolution = computeEvolutionMetrics(await readEvolutionHistory(ports, input));
  const deadCode = await collectOptionalDeadCodeEvidence({
    ports,
    targetPath: input.targetPath,
    targetUnits,
    includeDeadCode: input.includeDeadCode === true,
  });
  const { moduleDependencies, assessment, limitations } = assembleAssessReport({
    merged,
    evolution,
    targetUnits,
    isWorkspaceScope,
    ...(input.moduleDepth !== undefined ? { moduleDepth: input.moduleDepth } : {}),
    contractSummary: contractRes.value,
    sarifFindings: sarifRes.value?.externalFindings,
    sarifLimitations: sarifRes.value?.report.limitations ?? [],
    deadCode,
    extraLimitations: collectedRes.value.extraLimitations,
  });

  return ok({
    schemaVersion: "1.0",
    projectScope: isWorkspaceScope ? "workspace" : "single",
    workspace: doctorReport.descriptor,
    health: { status: doctorReport.status, checks: doctorReport.checks },
    evolution,
    moduleDependencies,
    assessment,
    byProject: collectedRes.value.byProject,
    ...(contractRes.value !== undefined ? { contractSummary: contractRes.value } : {}),
    limitations,
  });
}
