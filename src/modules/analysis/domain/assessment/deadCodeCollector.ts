import type {
  DeadCodeConfidence,
  DeadCodeFinding,
  DeadCodeFindingKind,
} from "../../../../languages/contracts/public.js";
import { compareWorkspacePaths } from "../../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../../shared/workspacePath.js";
import type {
  ArchitectureDebtEvidence,
  ArchitectureDebtFinding,
  AssessArchitectureInput,
} from "../architectureAssessmentTypes.js";
import type { DeadCodeAssessmentSummary } from "../externalEvidenceTypes.js";
import { createDebtFinding } from "./assessmentContext.js";
import type { AssessmentIndex } from "./assessmentContext.js";
import type { ArchitectureDebtCollector } from "./debtCollectors.js";

export type { DeadCodeAssessmentSummary };

const KIND_BASE_SCORE: Readonly<Record<DeadCodeFindingKind, number>> = {
  unused_file: 34,
  unused_dependency: 28,
  unused_export: 20,
  unused_symbol: 18,
};

const CONFIDENCE_BONUS: Readonly<Record<DeadCodeConfidence, number>> = {
  high: 8,
  medium: 4,
  low: 0,
};

const DORMANCY_BONUS = 14;
const ZERO_FAN_IN_BONUS = 6;
const MAX_VOLUME_BONUS = 18;
const MAX_SIZE_BONUS = 14;
const MAX_EVIDENCE_SYMBOLS = 5;

export function summarizeDeadCodeFindings(
  findings: readonly DeadCodeFinding[],
): DeadCodeAssessmentSummary {
  const byKind: Record<DeadCodeFindingKind, number> = {
    unused_file: 0,
    unused_export: 0,
    unused_symbol: 0,
    unused_dependency: 0,
  };
  const toolCounts = new Map<string, number>();
  const files = new Set<WorkspacePath>();

  for (const finding of findings) {
    byKind[finding.kind] += 1;
    toolCounts.set(finding.tool, (toolCounts.get(finding.tool) ?? 0) + 1);
    files.add(finding.file);
  }

  const byTool: Record<string, number> = {};
  for (const tool of [...toolCounts.keys()].sort()) {
    byTool[tool] = toolCounts.get(tool) ?? 0;
  }

  return {
    totalFindings: findings.length,
    affectedFiles: files.size,
    byKind,
    byTool,
  };
}

function groupDeadCodeByFile(
  findings: readonly DeadCodeFinding[],
): ReadonlyMap<WorkspacePath, readonly DeadCodeFinding[]> {
  const grouped = new Map<WorkspacePath, DeadCodeFinding[]>();
  for (const finding of findings) {
    const list = grouped.get(finding.file);
    if (list !== undefined) {
      list.push(finding);
    } else {
      grouped.set(finding.file, [finding]);
    }
  }
  return grouped;
}

function computeDeadCodeBaseScore(findings: readonly DeadCodeFinding[]): number {
  let maxKind = 0;
  let maxConfidence = 0;
  for (const finding of findings) {
    maxKind = Math.max(maxKind, KIND_BASE_SCORE[finding.kind]);
    maxConfidence = Math.max(maxConfidence, CONFIDENCE_BONUS[finding.confidence]);
  }
  const volumeBonus = Math.min(MAX_VOLUME_BONUS, Math.max(0, findings.length - 1) * 4);
  return maxKind + maxConfidence + volumeBonus;
}

function extractSampleNames(findings: readonly DeadCodeFinding[]): readonly string[] {
  const names = new Set<string>();
  for (const finding of findings) {
    const label = finding.symbolName ?? finding.dependencyName;
    if (label !== undefined && label.length > 0) {
      names.add(label);
    }
  }
  return [...names].sort().slice(0, MAX_EVIDENCE_SYMBOLS);
}

function formatDormancyContext(
  evolutionAvailable: boolean,
  commits: number,
  windowDays: number,
): string {
  if (!evolutionAvailable) return "Git evolution unavailable";
  if (commits === 0) return `0 commits in ${windowDays}d evolution window (dormant)`;
  return `${commits} commit(s) in ${windowDays}d window (recently edited; verify not WIP)`;
}

function buildDeadCodeEvidence(params: {
  readonly count: number;
  readonly kinds: readonly DeadCodeFindingKind[];
  readonly tools: readonly string[];
  readonly symbols: readonly string[];
  readonly fanIn: number | undefined;
  readonly effectiveLines: number | undefined;
  readonly evolutionAvailable: boolean;
  readonly commits: number;
  readonly dormant: boolean;
}): ArchitectureDebtEvidence {
  return {
    deadCodeFindingCount: params.count,
    deadCodeKinds: params.kinds,
    deadCodeTools: params.tools,
    ...(params.symbols.length > 0 ? { deadCodeSymbols: params.symbols } : {}),
    ...(params.fanIn !== undefined ? { fanIn: params.fanIn } : {}),
    ...(params.effectiveLines !== undefined ? { effectiveLines: params.effectiveLines } : {}),
    ...(params.evolutionAvailable
      ? { churnCommits: params.commits, dormantInEvolutionWindow: params.dormant }
      : {}),
  };
}

function computeDeadCodeRiskScore(
  fileFindings: readonly DeadCodeFinding[],
  dormant: boolean,
  fanIn: number,
  effectiveLines: number | undefined,
): number {
  const hasUnusedFile = fileFindings.some((item) => item.kind === "unused_file");
  const hasCodeFinding = fileFindings.some((item) => item.kind !== "unused_dependency");
  const sizeBoost =
    hasUnusedFile && effectiveLines !== undefined
      ? Math.min(MAX_SIZE_BONUS, Math.floor(effectiveLines / 50) * 2)
      : 0;
  return (
    computeDeadCodeBaseScore(fileFindings) +
    (dormant ? DORMANCY_BONUS : 0) +
    (hasCodeFinding && fanIn === 0 ? ZERO_FAN_IN_BONUS : 0) +
    sizeBoost
  );
}

function buildDeadCodeDebtForFile(
  file: WorkspacePath,
  fileFindings: readonly DeadCodeFinding[],
  input: AssessArchitectureInput,
  idx: AssessmentIndex,
): ArchitectureDebtFinding {
  const metrics = idx.metricsByFile.get(file);
  const commits = idx.churnByFile.get(file)?.commitCount ?? 0;
  const dormant = idx.evolutionAvailable && commits === 0;
  const fanIn = metrics?.fanIn ?? 0;
  const effectiveLines = idx.cxByFile.get(file)?.effectiveLines ?? metrics?.effectiveLines;
  const rawScore = computeDeadCodeRiskScore(fileFindings, dormant, fanIn, effectiveLines);

  const kinds = [...new Set(fileFindings.map((item) => item.kind))].sort();
  const tools = [...new Set(fileFindings.map((item) => item.tool))].sort();
  const symbols = extractSampleNames(fileFindings);
  const evidence = buildDeadCodeEvidence({
    count: fileFindings.length,
    kinds,
    tools,
    symbols,
    fanIn: metrics?.fanIn,
    effectiveLines,
    evolutionAvailable: idx.evolutionAvailable,
    commits,
    dormant,
  });

  const symbolNote = symbols.length > 0 ? `; symbols/deps: ${symbols.join(", ")}` : "";
  const dormancyNote = formatDormancyContext(idx.evolutionAvailable, commits, input.evolution.windowDays);

  return createDebtFinding(
    {
      id: `debt:deadcode:${file}`,
      category: "dead_code_bloat",
      rawScore,
      title: `Dead code bloat in ${file} (${fileFindings.length} finding(s) via ${tools.join(", ")})`,
      files: [file],
      evidence,
      whyPrioritize: `${fileFindings.length} dead-code finding(s) (${kinds.join(", ")}${symbolNote}); fanIn=${fanIn}, ${dormancyNote}.`,
    },
    idx,
  );
}

export function createDeadCodeCollector(
  findings: readonly DeadCodeFinding[],
): ArchitectureDebtCollector {
  return (input: AssessArchitectureInput, idx: AssessmentIndex): readonly ArchitectureDebtFinding[] => {
    if (findings.length === 0) return [];
    const byFile = groupDeadCodeByFile(findings);
    const sortedFiles = [...byFile.keys()].sort(compareWorkspacePaths);
    const result: ArchitectureDebtFinding[] = [];
    for (const file of sortedFiles) {
      const fileFindings = byFile.get(file);
      if (fileFindings !== undefined && fileFindings.length > 0) {
        result.push(buildDeadCodeDebtForFile(file, fileFindings, input, idx));
      }
    }
    return result;
  };
}
