import { compareWorkspacePaths } from "../../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../../shared/workspacePath.js";
import type {
  ArchitectureDebtEvidence,
  ArchitectureDebtFinding,
  AssessArchitectureInput,
} from "../architectureAssessmentTypes.js";
import type {
  ExternalEvidenceCategory,
  ExternalEvidenceFinding,
  ExternalEvidenceSeverity,
  ExternalFindingsSummary,
} from "../externalEvidenceTypes.js";
import {
  computeFileEvolutionBoost,
  createDebtFinding,
  isTestLikeFile,
} from "./assessmentContext.js";
import type { AssessmentIndex } from "./assessmentContext.js";
import type { ArchitectureDebtCollector } from "./debtCollectors.js";

const SEVERITY_BASE_SCORE: Readonly<Record<ExternalEvidenceSeverity, number>> = {
  error: 36,
  warning: 22,
  note: 10,
};

const CATEGORY_BONUS: Readonly<Record<ExternalEvidenceCategory, number>> = {
  security: 12,
  reliability: 5,
  maintainability: 0,
  unknown: 0,
};

export function summarizeExternalFindings(
  findings: readonly ExternalEvidenceFinding[],
): ExternalFindingsSummary {
  const bySeverity: Record<ExternalEvidenceSeverity, number> = {
    error: 0,
    warning: 0,
    note: 0,
  };
  const byCategory: Record<ExternalEvidenceCategory, number> = {
    security: 0,
    reliability: 0,
    maintainability: 0,
    unknown: 0,
  };
  const toolCounts = new Map<string, number>();
  const files = new Set<WorkspacePath>();

  for (const finding of findings) {
    bySeverity[finding.severity] += 1;
    byCategory[finding.category] += 1;
    toolCounts.set(finding.sourceTool, (toolCounts.get(finding.sourceTool) ?? 0) + 1);
    files.add(finding.file);
  }

  const byTool: Record<string, number> = {};
  for (const tool of [...toolCounts.keys()].sort()) {
    byTool[tool] = toolCounts.get(tool) ?? 0;
  }

  return {
    totalFindings: findings.length,
    affectedFiles: files.size,
    bySeverity,
    byCategory,
    byTool,
  };
}

function groupFindingsByFile(
  findings: readonly ExternalEvidenceFinding[],
): ReadonlyMap<WorkspacePath, readonly ExternalEvidenceFinding[]> {
  const grouped = new Map<WorkspacePath, ExternalEvidenceFinding[]>();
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

function computeExternalBaseScore(findings: readonly ExternalEvidenceFinding[]): number {
  let maxSev = 0;
  let maxCat = 0;
  for (const finding of findings) {
    maxSev = Math.max(maxSev, SEVERITY_BASE_SCORE[finding.severity]);
    maxCat = Math.max(maxCat, CATEGORY_BONUS[finding.category]);
  }
  const volumeBonus = Math.min(20, Math.max(0, findings.length - 1) * 5);
  return maxSev + maxCat + volumeBonus;
}

function buildExternalDebtForFile(
  file: WorkspacePath,
  fileFindings: readonly ExternalEvidenceFinding[],
  idx: AssessmentIndex,
): ArchitectureDebtFinding {
  const metrics = idx.metricsByFile.get(file);
  const churn = idx.churnByFile.get(file);
  const testCount = (idx.relatedTests[file] ?? []).length;
  const fanIn = metrics?.fanIn ?? 0;
  const inCycle = metrics?.inCycle ?? false;

  const baseScore = computeExternalBaseScore(fileFindings);
  const fanInBoost = Math.min(18, fanIn * 3);
  const cycleBoost = inCycle ? 12 : 0;
  const untestedBoost = testCount === 0 && !isTestLikeFile(file) ? 15 : 0;
  const evoBoost = computeFileEvolutionBoost(file, idx);
  const rawScore = baseScore + fanInBoost + cycleBoost + untestedBoost + evoBoost;

  const tools = [...new Set(fileFindings.map((item) => item.sourceTool))].sort();
  const ruleIds = [...new Set(fileFindings.map((item) => item.ruleId))].sort();
  const errorCount = fileFindings.filter((item) => item.severity === "error").length;
  const securityCount = fileFindings.filter((item) => item.category === "security").length;

  const evidence: ArchitectureDebtEvidence = {
    externalFindingCount: fileFindings.length,
    externalTools: tools,
    externalRuleIds: ruleIds,
    relatedTestCount: testCount,
    ...(metrics !== undefined ? { fanIn: metrics.fanIn } : {}),
    ...(churn !== undefined ? { churnCommits: churn.commitCount } : {}),
  };

  const riskContext = [
    `fanIn=${fanIn}`,
    inCycle ? "in-cycle" : "acyclic",
    `tests=${testCount}`,
    ...(churn !== undefined ? [`churn=${churn.commitCount} commits`] : []),
  ].join(", ");

  return createDebtFinding(
    {
      id: `debt:external:${file}`,
      category: "external_finding",
      rawScore,
      title: `External findings in ${file} (${fileFindings.length} issue(s) from ${tools.join(", ")})`,
      files: [file],
      evidence,
      whyPrioritize: `${fileFindings.length} external finding(s) (${errorCount} error, ${securityCount} security; rules: ${ruleIds.slice(0, 3).join(", ")}) amplified by ${riskContext}.`,
    },
    idx,
  );
}

export function createExternalFindingCollector(
  findings: readonly ExternalEvidenceFinding[],
): ArchitectureDebtCollector {
  return (_input: AssessArchitectureInput, idx: AssessmentIndex): readonly ArchitectureDebtFinding[] => {
    if (findings.length === 0) return [];
    const byFile = groupFindingsByFile(findings);
    const sortedFiles = [...byFile.keys()].sort(compareWorkspacePaths);
    const result: ArchitectureDebtFinding[] = [];
    for (const file of sortedFiles) {
      const fileFindings = byFile.get(file);
      if (fileFindings !== undefined && fileFindings.length > 0) {
        result.push(buildExternalDebtForFile(file, fileFindings, idx));
      }
    }
    return result;
  };
}
