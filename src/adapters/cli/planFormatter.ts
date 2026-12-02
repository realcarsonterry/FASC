import type { PlanRefactorReport } from "../../workflows/plan-refactor/index.js";

function appendSafeStepsSection(lines: string[], report: PlanRefactorReport): void {
  if (report.plan.safeSteps.length === 0) {
    lines.push("Safe Micro-Refactor Steps: none");
    return;
  }
  lines.push("Safe Micro-Refactor Steps (bottom-up):");
  for (const step of report.plan.safeSteps) {
    lines.push(
      `  ${step.order}. [${step.riskLevel.toUpperCase()}] ${step.action} — ${step.file} (layer=${step.layer}, score=${step.metrics.hotspotScore}, loc=${step.metrics.effectiveLines})`,
    );
  }
}

function appendCycleStepsSection(lines: string[], report: PlanRefactorReport): void {
  if (report.plan.cycleBreakSteps.length === 0) {
    lines.push("Cycle-Break Prerequisites: none");
    return;
  }
  lines.push("Cycle-Break Prerequisites:");
  for (const step of report.plan.cycleBreakSteps) {
    const blockedNote =
      step.blockedMemberFiles.length > 0
        ? ` [blocked members: ${step.blockedMemberFiles.join(", ")}]`
        : "";
    lines.push(`  - ${step.cycleId}: ${step.files.join(" <-> ")}${blockedNote}`);
  }
}

function appendBlockedFilesSection(lines: string[], report: PlanRefactorReport): void {
  if (report.plan.blockedFiles.length === 0) {
    lines.push("Blocked Files: none");
    return;
  }
  lines.push("Blocked Files (manual review required):");
  for (const item of report.plan.blockedFiles) {
    lines.push(
      `  - ${item.file} (blocking unknowns: ${item.blockingUnknownIds.join(", ")})`,
    );
  }
}

export function formatPlanReportText(report: PlanRefactorReport): string {
  const { summary } = report.plan;
  const lines: string[] = [
    `Workspace: ${report.workspace.name} (${report.workspace.workspaceId})`,
    `Health: ${report.health.status} | Type Diagnostics: ${report.diagnostics.summary.errorCount} error(s)`,
    `Plan Summary: ${summary.totalFiles} files | safe=${summary.safeStepCount} | cycleBreak=${summary.cycleBreakStepCount} | blocked=${summary.blockedFileCount}`,
    `Ordering: ${report.plan.orderingStrategy}`,
  ];

  appendBlockedFilesSection(lines, report);
  appendCycleStepsSection(lines, report);
  appendSafeStepsSection(lines, report);

  return `${lines.join("\n")}\n`;
}
