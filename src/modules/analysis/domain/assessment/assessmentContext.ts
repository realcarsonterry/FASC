import type { ProjectUnitId } from "../../../../shared/languageId.js";
import type { WorkspacePath } from "../../../../shared/workspacePath.js";
import type {
  ArchitectureDebtCategory,
  ArchitectureDebtEvidence,
  ArchitectureDebtFinding,
  ArchitectureDebtSeverity,
  AssessArchitectureInput,
  FileChurnMetrics,
  FileProjectOwner,
} from "../architectureAssessmentTypes.js";
import type { EscapeHatchFinding, FileComplexityMetrics } from "../fitnessTypes.js";
import type { FileMetrics } from "../types.js";

export interface AssessmentIndex {
  readonly metricsByFile: ReadonlyMap<WorkspacePath, FileMetrics>;
  readonly cxByFile: ReadonlyMap<WorkspacePath, FileComplexityMetrics>;
  readonly churnByFile: ReadonlyMap<WorkspacePath, FileChurnMetrics>;
  readonly maxCouplingByFile: ReadonlyMap<WorkspacePath, number>;
  readonly hatchesByFile: ReadonlyMap<WorkspacePath, readonly EscapeHatchFinding[]>;
  readonly evolutionAvailable: boolean;
  readonly relatedTests: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  readonly projectByFile: Readonly<Record<WorkspacePath, FileProjectOwner>>;
}

export interface FileAssessmentSignals {
  readonly lines: number;
  readonly maxFn: number;
  readonly maxCc: number;
  readonly testCount: number;
  readonly churn: FileChurnMetrics | undefined;
  readonly commits: number;
}

export interface DebtFindingDraft {
  readonly id: string;
  readonly category: ArchitectureDebtCategory;
  readonly rawScore: number;
  readonly title: string;
  readonly files: readonly WorkspacePath[];
  readonly projects?: readonly ProjectUnitId[];
  readonly evidence: ArchitectureDebtEvidence;
  readonly whyPrioritize: string;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toSeverity(score: number): ArchitectureDebtSeverity {
  if (score >= 80) return "critical";
  if (score >= 55) return "high";
  if (score >= 30) return "medium";
  return "low";
}

export function isTestLikeFile(filePath: WorkspacePath): boolean {
  const segments = filePath.toLowerCase().split("/");
  const base = segments[segments.length - 1] ?? "";
  return (
    segments.some((seg) => seg === "__tests__" || seg === "test" || seg === "tests") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.(py|go)$/.test(base) ||
    base === "conftest.py"
  );
}

export function resolveProjects(
  files: readonly WorkspacePath[],
  projectByFile: Readonly<Record<WorkspacePath, FileProjectOwner>>,
): readonly ProjectUnitId[] {
  const ids = new Set<ProjectUnitId>();
  for (const file of files) {
    const owner = projectByFile[file];
    if (owner !== undefined) ids.add(owner.projectId);
  }
  return [...ids].sort();
}

export function computeFileEvolutionBoost(
  file: WorkspacePath,
  idx: AssessmentIndex,
): number {
  if (!idx.evolutionAvailable) return 0;
  const churn = idx.churnByFile.get(file);
  return round2(
    (churn?.commitCount ?? 0) * 8 +
      (churn?.recencyScore ?? 0) * 6 +
      (idx.maxCouplingByFile.get(file) ?? 0) * 10,
  );
}

export function buildAssessmentIndex(input: AssessArchitectureInput): AssessmentIndex {
  const maxCouplingByFile = new Map<WorkspacePath, number>();
  for (const pair of input.evolution.coChangePairs) {
    maxCouplingByFile.set(pair.fileA, Math.max(maxCouplingByFile.get(pair.fileA) ?? 0, pair.couplingRatio));
    maxCouplingByFile.set(pair.fileB, Math.max(maxCouplingByFile.get(pair.fileB) ?? 0, pair.couplingRatio));
  }
  const hatchesByFile = new Map<WorkspacePath, EscapeHatchFinding[]>();
  for (const finding of input.architectureFitness.escapeHatches) {
    const list = hatchesByFile.get(finding.file);
    if (list !== undefined) {
      list.push(finding);
    } else {
      hatchesByFile.set(finding.file, [finding]);
    }
  }
  return {
    metricsByFile: new Map(input.dependencyGraph.files.map((file) => [file.path, file])),
    cxByFile: new Map(input.architectureFitness.fileComplexity.map((cx) => [cx.file, cx])),
    churnByFile: new Map(input.evolution.fileChurn.map((churn) => [churn.file, churn])),
    maxCouplingByFile,
    hatchesByFile,
    evolutionAvailable: input.evolution.available,
    relatedTests: input.relatedTestFilesByFile,
    projectByFile: input.projectByFile ?? {},
  };
}

export function readFileSignals(
  file: WorkspacePath,
  metrics: FileMetrics,
  idx: AssessmentIndex,
): FileAssessmentSignals {
  const cx = idx.cxByFile.get(file);
  const churn = idx.churnByFile.get(file);
  return {
    lines: cx?.effectiveLines ?? metrics.effectiveLines,
    maxFn: cx?.maxFunctionLines ?? 0,
    maxCc: cx?.maxCyclomaticComplexity ?? 0,
    testCount: (idx.relatedTests[file] ?? []).length,
    churn,
    commits: churn?.commitCount ?? 0,
  };
}

export function createDebtFinding(
  draft: DebtFindingDraft,
  idx: AssessmentIndex,
): ArchitectureDebtFinding {
  const score = round2(draft.rawScore);
  return {
    id: draft.id,
    category: draft.category,
    severity: toSeverity(score),
    priorityScore: score,
    title: draft.title,
    files: draft.files,
    projects: draft.projects ?? resolveProjects(draft.files, idx.projectByFile),
    evidence: draft.evidence,
    whyPrioritize: draft.whyPrioritize,
  };
}
