import type { AssessArchitectureReport } from "../../workflows/assess-architecture/index.js";

const MAX_DISPLAY_FINDINGS = 15;
const MAX_DISPLAY_CO_CHANGES = 10;

export function formatAssessReportText(report: AssessArchitectureReport): string {
  const lines: string[] = [];
  const { assessment, evolution, moduleDependencies } = report;

  lines.push(`Architecture Assessment: ${report.workspace.name} (${report.projectScope})`);
  lines.push(
    `Overall Risk Score: ${assessment.summary.overallRiskScore} | Findings: ${assessment.summary.totalFindings} (critical=${assessment.summary.bySeverity.critical}, high=${assessment.summary.bySeverity.high}, medium=${assessment.summary.bySeverity.medium}, low=${assessment.summary.bySeverity.low})`,
  );

  const evoStatus = evolution.available
    ? `available (${evolution.analyzedCommitCount} commits / ${evolution.windowDays}d, ${evolution.coChangePairs.length} co-change pairs)`
    : `degraded [${evolution.degradedReason ?? "UNAVAILABLE"}]`;
  lines.push(`Git Evolution: ${evoStatus}`);
  lines.push(
    `Module Topology (depth=${moduleDependencies.moduleDepth}): ${moduleDependencies.summary.moduleCount} module(s), ${moduleDependencies.summary.crossModuleEdgeCount} cross-module edge(s), ${moduleDependencies.summary.moduleCycleCount} module cycle(s), avg instability=${moduleDependencies.summary.averageInstability}`,
  );

  if (evolution.coChangePairs.length > 0) {
    lines.push("Top Co-change Coupling Pairs:");
    for (const pair of evolution.coChangePairs.slice(0, MAX_DISPLAY_CO_CHANGES)) {
      const tag = pair.isCrossLanguage ? "cross-language" : pair.isCrossDirectory ? "cross-dir" : "same-dir";
      lines.push(`  - ${pair.fileA} <-> ${pair.fileB} (${pair.coChangeCount} commits, coupling=${pair.couplingRatio}, ${tag})`);
    }
  }

  if (assessment.findings.length > 0) {
    lines.push("Top Technical Debt Findings:");
    for (const finding of assessment.findings.slice(0, MAX_DISPLAY_FINDINGS)) {
      lines.push(`  - [${finding.severity.toUpperCase()} | ${finding.priorityScore}] (${finding.category}) ${finding.title}`);
      lines.push(`    Why: ${finding.whyPrioritize}`);
    }
  }

  if (report.limitations.length > 0) {
    lines.push("Limitations:");
    for (const lim of report.limitations) {
      lines.push(`  - ${lim}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
