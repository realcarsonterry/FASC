import type { DeadCodeFinding, DeadCodeFindingKind } from "../../../languages/contracts/public.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  DeadCodeAssessmentSummary,
  ExternalEvidenceFinding,
  ExternalFindingsSummary,
} from "./externalEvidenceTypes.js";
import type { ArchitectureFitnessSnapshot } from "./fitnessTypes.js";
import type { DependencyEdge, DependencyGraphReport, FileMetrics, UnknownScanReport } from "./types.js";

export interface EvolutionFileChange {
  readonly commitSha: string;
  readonly committedAtIso: string;
  readonly file: WorkspacePath;
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly isBinary?: boolean;
}

export interface EvolutionHistoryInput {
  readonly available: boolean;
  readonly degradedReason: string | null;
  readonly degradedDetail?: string;
  readonly windowDays: number;
  readonly maxCommits: number;
  readonly maxFilesPerCommit?: number;
  readonly scannedCommitCount: number;
  readonly skippedBulkCommitCount?: number;
  readonly truncated?: boolean;
  readonly changes: readonly EvolutionFileChange[];
  readonly referenceTimeIso?: string;
}

export interface ComputeEvolutionMetricsOptions {
  readonly maxFilesPerCommit?: number;
  readonly minCoChangeCount?: number;
  readonly minCoChangeRatio?: number;
}

export interface FileChurnMetrics {
  readonly file: WorkspacePath;
  readonly commitCount: number;
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly netLines: number;
  readonly totalChurnLines: number;
  readonly lastChangedAt: string;
  readonly recencyScore: number;
  readonly churnScore: number;
}

export interface CoChangePair {
  readonly fileA: WorkspacePath;
  readonly fileB: WorkspacePath;
  readonly coChangeCount: number;
  readonly fileACommitCount: number;
  readonly fileBCommitCount: number;
  readonly couplingRatio: number;
  readonly isCrossLanguage: boolean;
  readonly isCrossDirectory: boolean;
}

export interface EvolutionEvidenceReport {
  readonly available: boolean;
  readonly degradedReason: string | null;
  readonly windowDays: number;
  readonly scannedCommitCount: number;
  readonly analyzedCommitCount: number;
  readonly skippedBulkCommitCount: number;
  readonly truncated: boolean;
  readonly fileChurn: readonly FileChurnMetrics[];
  readonly coChangePairs: readonly CoChangePair[];
  readonly limitations: readonly string[];
}

export interface ComputeModuleDependencyMapInput {
  readonly files: readonly Pick<FileMetrics, "path" | "effectiveLines">[];
  readonly edges: readonly DependencyEdge[];
  readonly projectRoots?: readonly ProjectRootPath[];
  readonly sourceRoots?: readonly WorkspacePath[];
  readonly moduleDepth?: number;
}

export interface ModuleDependencyNode {
  readonly moduleId: string;
  readonly projectRoot: ProjectRootPath;
  readonly fileCount: number;
  readonly effectiveLines: number;
  readonly internalEdgeCount: number;
  readonly afferentCoupling: number;
  readonly efferentCoupling: number;
  readonly instability: number;
  readonly inCycle: boolean;
}

export interface ModuleDependencyEdge {
  readonly from: string;
  readonly to: string;
  readonly edgeCount: number;
  readonly runtimeEdgeCount: number;
  readonly typeOnlyEdgeCount: number;
}

export interface ModuleDependencyCycle {
  readonly id: string;
  readonly modules: readonly string[];
  readonly edgeCount: number;
  readonly runtimeEdgeCount: number;
  readonly typeOnlyEdgeCount: number;
}

export interface ModuleDependencyMapSummary {
  readonly moduleCount: number;
  readonly crossModuleEdgeCount: number;
  readonly internalEdgeCount: number;
  readonly moduleCycleCount: number;
  readonly averageInstability: number;
}

export interface ModuleDependencyMap {
  readonly moduleDepth: number;
  readonly modules: readonly ModuleDependencyNode[];
  readonly edges: readonly ModuleDependencyEdge[];
  readonly cycles: readonly ModuleDependencyCycle[];
  readonly summary: ModuleDependencyMapSummary;
}

export const CORE_ARCHITECTURE_DEBT_CATEGORIES = [
  "cyclic_architecture",
  "complexity_hotspot",
  "evolution_churn_coupling",
  "untested_risk",
  "escape_hatch_erosion",
  "shared_contract_risk",
] as const;

export const OPTIONAL_ARCHITECTURE_DEBT_CATEGORIES = [
  "external_finding",
  "dead_code_bloat",
] as const;

export const ARCHITECTURE_DEBT_CATEGORIES = [
  ...CORE_ARCHITECTURE_DEBT_CATEGORIES,
  ...OPTIONAL_ARCHITECTURE_DEBT_CATEGORIES,
] as const;

export type CoreArchitectureDebtCategory =
  (typeof CORE_ARCHITECTURE_DEBT_CATEGORIES)[number];
export type OptionalArchitectureDebtCategory =
  (typeof OPTIONAL_ARCHITECTURE_DEBT_CATEGORIES)[number];
export type ArchitectureDebtCategory =
  | CoreArchitectureDebtCategory
  | OptionalArchitectureDebtCategory;
export type ArchitectureDebtSeverity = "critical" | "high" | "medium" | "low";

export const ASSESSMENT_PRIORITY_FORMULA =
  "priorityScore = staticRiskScore + (evolutionAvailable ? churnCommits * 8 + recencyScore * 6 + maxCoChangeCoupling * 10 : 0)";

export interface SharedContractImpactSignal {
  readonly assetPath: WorkspacePath;
  readonly assetKind: string;
  readonly projectId: ProjectUnitId;
  readonly file: WorkspacePath;
  readonly confidence: "deterministic" | "inferred";
  readonly matchedSymbol: string;
}

export interface FileProjectOwner {
  readonly projectId: ProjectUnitId;
  readonly language: LanguageId;
}

export interface AssessArchitectureInput {
  readonly dependencyGraph: DependencyGraphReport;
  readonly unknowns: UnknownScanReport;
  readonly architectureFitness: ArchitectureFitnessSnapshot;
  readonly relatedTestFilesByFile: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly evolution: EvolutionEvidenceReport;
  readonly moduleDependencies: ModuleDependencyMap;
  readonly contractImpacts?: readonly SharedContractImpactSignal[];
  readonly projectByFile?: Readonly<Record<WorkspacePath, FileProjectOwner>>;
  readonly externalFindings?: readonly ExternalEvidenceFinding[];
  readonly deadCodeFindings?: readonly DeadCodeFinding[];
}

export interface ArchitectureDebtEvidence {
  readonly cycleSize?: number;
  readonly effectiveLines?: number;
  readonly maxFunctionLines?: number;
  readonly maxCyclomaticComplexity?: number;
  readonly fanIn?: number;
  readonly churnCommits?: number;
  readonly recencyScore?: number;
  readonly coChangeCount?: number;
  readonly couplingRatio?: number;
  readonly isCrossLanguage?: boolean;
  readonly escapeHatchCount?: number;
  readonly relatedTestCount?: number;
  readonly contractAssetPath?: WorkspacePath;
  readonly impactedProjectCount?: number;
  readonly externalFindingCount?: number;
  readonly externalTools?: readonly string[];
  readonly externalRuleIds?: readonly string[];
  readonly deadCodeFindingCount?: number;
  readonly deadCodeKinds?: readonly DeadCodeFindingKind[];
  readonly deadCodeTools?: readonly string[];
  readonly deadCodeSymbols?: readonly string[];
  readonly dormantInEvolutionWindow?: boolean;
}

export interface ArchitectureDebtFinding {
  readonly id: string;
  readonly category: ArchitectureDebtCategory;
  readonly severity: ArchitectureDebtSeverity;
  readonly priorityScore: number;
  readonly title: string;
  readonly files: readonly WorkspacePath[];
  readonly projects: readonly ProjectUnitId[];
  readonly evidence: ArchitectureDebtEvidence;
  readonly whyPrioritize: string;
}

export interface ArchitectureAssessmentSummary {
  readonly totalFindings: number;
  readonly byCategory: Readonly<
    Record<CoreArchitectureDebtCategory, number> &
      Partial<Record<OptionalArchitectureDebtCategory, number>>
  >;
  readonly bySeverity: Readonly<Record<ArchitectureDebtSeverity, number>>;
  readonly overallRiskScore: number;
  readonly evolutionAvailable: boolean;
}

export interface ArchitectureAssessmentReport {
  readonly priorityFormula: string;
  readonly summary: ArchitectureAssessmentSummary;
  readonly findings: readonly ArchitectureDebtFinding[];
  readonly externalFindingsSummary?: ExternalFindingsSummary;
  readonly deadCodeSummary?: DeadCodeAssessmentSummary;
  readonly limitations: readonly string[];
}
