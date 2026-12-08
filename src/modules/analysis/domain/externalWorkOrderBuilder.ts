import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ExternalEvidenceFinding } from "./externalEvidenceTypes.js";
import {
  computeCalibratedScore,
  isTestLikePath,
  makeLockOrder,
  resolveRelatedTests,
} from "./workOrderScoring.js";
import type {
  DraftWorkOrder,
  ScoredOrderGroup,
  WorkOrderScoringContext,
} from "./workOrderScoring.js";

interface ExternalFileCandidate {
  readonly file: WorkspacePath;
  readonly findings: readonly ExternalEvidenceFinding[];
  readonly relatedTests: readonly WorkspacePath[];
  readonly score: number;
  readonly maxChurnCommits: number;
  readonly hasError: boolean;
  readonly hasSecurity: boolean;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isActionableHighRisk(finding: ExternalEvidenceFinding): boolean {
  return (
    finding.severity === "error" ||
    (finding.severity === "warning" && finding.category === "security")
  );
}

function groupHighRiskByFile(
  findings: readonly ExternalEvidenceFinding[],
): ReadonlyMap<WorkspacePath, readonly ExternalEvidenceFinding[]> {
  const grouped = new Map<WorkspacePath, ExternalEvidenceFinding[]>();
  for (const finding of findings) {
    if (!isActionableHighRisk(finding)) continue;
    const list = grouped.get(finding.file);
    if (list !== undefined) {
      list.push(finding);
    } else {
      grouped.set(finding.file, [finding]);
    }
  }
  return grouped;
}

function computeExternalRiskBoost(findings: readonly ExternalEvidenceFinding[]): number {
  let errorCount = 0;
  let securityCount = 0;
  let warningCount = 0;
  for (const item of findings) {
    if (item.severity === "error") errorCount += 1;
    if (item.severity === "warning") warningCount += 1;
    if (item.category === "security") securityCount += 1;
  }
  return Math.min(45, errorCount * 16 + warningCount * 8) + Math.min(24, securityCount * 12);
}

function buildCandidates(
  byFile: ReadonlyMap<WorkspacePath, readonly ExternalEvidenceFinding[]>,
  ctx: WorkOrderScoringContext,
): readonly ExternalFileCandidate[] {
  const candidates: ExternalFileCandidate[] = [];
  for (const [file, fileFindings] of byFile) {
    const relatedTests = resolveRelatedTests([file], ctx);
    const calibrated = computeCalibratedScore([file], relatedTests.length, ctx);
    const extBoost = computeExternalRiskBoost(fileFindings);
    candidates.push({
      file,
      findings: fileFindings,
      relatedTests,
      score: round2(calibrated.score + extBoost),
      maxChurnCommits: calibrated.maxChurnCommits,
      hasError: fileFindings.some((item) => item.severity === "error"),
      hasSecurity: fileFindings.some((item) => item.category === "security"),
    });
  }

  candidates.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return compareWorkspacePaths(left.file, right.file);
  });
  return candidates;
}

function buildOrderGroupForCandidate(
  candidate: ExternalFileCandidate,
  seq: number,
  ctx: WorkOrderScoringContext,
): ScoredOrderGroup {
  const lines = ctx.metricsByFile.get(candidate.file)?.effectiveLines ?? 80;
  const tools = [...new Set(candidate.findings.map((item) => item.sourceTool))].sort();
  const ruleIds = [...new Set(candidate.findings.map((item) => item.ruleId))].sort();
  const orders: DraftWorkOrder[] = [];
  const prerequisites: string[] = [];

  if (!isTestLikePath(candidate.file) && candidate.relatedTests.length === 0) {
    const lockId = `wo-lock-ext-${seq}`;
    const lockReason = `High-risk external findings (${ruleIds.slice(0, 3).join(", ")}) in '${candidate.file}' with 0 discovered related tests; lock observable behavior before remediating.`;
    orders.push(makeLockOrder(lockId, [candidate.file], lines, lockReason, candidate.score));
    prerequisites.push(lockId);
  }

  const churnNote =
    candidate.maxChurnCommits > 0
      ? ` Evolution evidence: ${candidate.maxChurnCommits} recent commit(s).`
      : "";

  orders.push({
    orderId: `wo-ext-${seq}`,
    priorityScore: candidate.score,
    recommendedMode: "refactor",
    recommendedIntent: "general_refactor",
    targetFiles: [candidate.file],
    relatedTestFiles: candidate.relatedTests,
    estimatedBlastRadius: {
      fileCount: 1,
      estimatedLines: lines,
      riskLevel: candidate.hasError || candidate.hasSecurity ? "high" : "medium",
    },
    prerequisites,
    requiresHumanApproval: false,
    blockingUnknownIds: [],
    acceptanceCriteria: [
      `Remediate ${candidate.findings.length} high-risk external finding(s) in '${candidate.file}' (${ruleIds.slice(0, 5).join(", ")}).`,
      "Preserve Public API and pass all required verification gates with 0 new escape hatches.",
    ],
    rationale: `Deduplicated external findings from ${tools.join(", ")} (${candidate.findings.length} high-risk issue(s)) in '${candidate.file}'.${churnNote}`,
  });

  return { score: candidate.score, originalIndex: seq - 1, orders };
}

export function buildExternalWorkOrderGroups(
  findings: readonly ExternalEvidenceFinding[],
  ctx: WorkOrderScoringContext,
): readonly ScoredOrderGroup[] {
  if (findings.length === 0) return [];
  const byFile = groupHighRiskByFile(findings);
  if (byFile.size === 0) return [];

  const candidates = buildCandidates(byFile, ctx);
  return candidates.map((candidate, index) => buildOrderGroupForCandidate(candidate, index + 1, ctx));
}
