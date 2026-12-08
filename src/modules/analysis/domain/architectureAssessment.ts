import { ASSESSMENT_PRIORITY_FORMULA } from "./architectureAssessmentTypes.js";
import type {
  ArchitectureAssessmentReport,
  ArchitectureAssessmentSummary,
  ArchitectureDebtFinding,
  ArchitectureDebtSeverity,
  AssessArchitectureInput,
  CoreArchitectureDebtCategory,
  OptionalArchitectureDebtCategory,
} from "./architectureAssessmentTypes.js";
import { buildAssessmentIndex, round2 } from "./assessment/assessmentContext.js";
import {
  createDeadCodeCollector,
  summarizeDeadCodeFindings,
} from "./assessment/deadCodeCollector.js";
import { BUILTIN_DEBT_COLLECTORS } from "./assessment/debtCollectors.js";
import type { ArchitectureDebtCollector } from "./assessment/debtCollectors.js";
import {
  createExternalFindingCollector,
  summarizeExternalFindings,
} from "./assessment/externalFindingCollector.js";

export interface AssessArchitectureOptions {
  readonly extraCollectors?: readonly ArchitectureDebtCollector[];
}

function compareDebtFindings(
  left: ArchitectureDebtFinding,
  right: ArchitectureDebtFinding,
): number {
  if (right.priorityScore !== left.priorityScore) {
    return right.priorityScore - left.priorityScore;
  }
  if (left.id < right.id) {
    return -1;
  }
  if (left.id > right.id) {
    return 1;
  }
  return 0;
}

function summarizeDebtFindings(
  findings: readonly ArchitectureDebtFinding[],
  evolutionAvailable: boolean,
): ArchitectureAssessmentSummary {
  const coreCounts: Record<CoreArchitectureDebtCategory, number> = {
    cyclic_architecture: 0,
    complexity_hotspot: 0,
    evolution_churn_coupling: 0,
    untested_risk: 0,
    escape_hatch_erosion: 0,
    shared_contract_risk: 0,
  };
  const bySeverity: Record<ArchitectureDebtSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  const optionalCounts: Partial<Record<OptionalArchitectureDebtCategory, number>> = {};
  for (const finding of findings) {
    if (finding.category === "external_finding" || finding.category === "dead_code_bloat") {
      optionalCounts[finding.category] = (optionalCounts[finding.category] ?? 0) + 1;
    } else {
      coreCounts[finding.category] += 1;
    }
    bySeverity[finding.severity] += 1;
  }
  const byCategory: ArchitectureAssessmentSummary["byCategory"] = {
    ...coreCounts,
    ...optionalCounts,
  };
  const topScores = findings.slice(0, 5).map((finding) => finding.priorityScore);
  const overallRiskScore =
    topScores.length === 0
      ? 0
      : round2(topScores.reduce((sum, value) => sum + value, 0) / topScores.length);
  return {
    totalFindings: findings.length,
    byCategory,
    bySeverity,
    overallRiskScore,
    evolutionAvailable,
  };
}

export function assessArchitecture(
  input: AssessArchitectureInput,
  options?: AssessArchitectureOptions,
): ArchitectureAssessmentReport {
  const index = buildAssessmentIndex(input);
  const collectors: ArchitectureDebtCollector[] = [
    ...BUILTIN_DEBT_COLLECTORS,
    ...(input.externalFindings !== undefined && input.externalFindings.length > 0
      ? [createExternalFindingCollector(input.externalFindings)]
      : []),
    ...(input.deadCodeFindings !== undefined && input.deadCodeFindings.length > 0
      ? [createDeadCodeCollector(input.deadCodeFindings)]
      : []),
    ...(options?.extraCollectors ?? []),
  ];
  const findings: ArchitectureDebtFinding[] = [];
  for (const collect of collectors) {
    findings.push(...collect(input, index));
  }
  findings.sort(compareDebtFindings);

  const externalFindingsSummary =
    input.externalFindings !== undefined
      ? summarizeExternalFindings(input.externalFindings)
      : undefined;
  const deadCodeSummary =
    input.deadCodeFindings !== undefined
      ? summarizeDeadCodeFindings(input.deadCodeFindings)
      : undefined;

  return {
    priorityFormula: ASSESSMENT_PRIORITY_FORMULA,
    summary: summarizeDebtFindings(findings, index.evolutionAvailable),
    findings,
    ...(externalFindingsSummary !== undefined ? { externalFindingsSummary } : {}),
    ...(deadCodeSummary !== undefined ? { deadCodeSummary } : {}),
    limitations: [...new Set([...input.unknowns.limitations, ...input.evolution.limitations])],
  };
}
