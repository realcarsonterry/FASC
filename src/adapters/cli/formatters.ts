import type {
  AnalyzeWorkspaceReport,
  WorkspaceDoctorReport,
} from "../../workflows/analyze-workspace/index.js";

function formatRevisionLine(report: WorkspaceDoctorReport["descriptor"]["revision"]): string {
  if (report.kind === "git") {
    const dirtyTag = report.dirty ? "dirty" : "clean";
    return `git:${report.value.slice(0, 12)} (${report.gitScope}, ${dirtyTag})`;
  }
  return `content-hash:${report.value} (degraded: ${report.degradedReason})`;
}

export function formatDoctorReportText(report: WorkspaceDoctorReport): string {
  const lines: string[] = [
    `Workspace: ${report.descriptor.name} (${report.descriptor.workspaceId})`,
    `Status: ${report.status}`,
    `TsConfig: ${report.descriptor.tsconfigPath ?? "<missing>"}`,
    `Revision: ${formatRevisionLine(report.descriptor.revision)}`,
    "Checks:",
  ];

  for (const check of report.checks) {
    lines.push(`  [${check.status.toUpperCase()}] ${check.id}: ${check.message}`);
  }

  return `${lines.join("\n")}\n`;
}

function appendCyclesSection(lines: string[], report: AnalyzeWorkspaceReport): void {
  if (report.dependencyGraph.cycles.length === 0) {
    lines.push("Cycles: none");
    return;
  }
  lines.push("Cycles:");
  for (const cycle of report.dependencyGraph.cycles) {
    const kindNote = cycle.isSelfLoop ? "self-loop" : `${cycle.files.length} files`;
    lines.push(`  - ${cycle.id} (${kindNote}): ${cycle.files.join(" <-> ")}`);
  }
}

function appendUnknownsSection(lines: string[], report: AnalyzeWorkspaceReport): void {
  if (report.unknowns.items.length === 0) {
    lines.push("Unknowns: none");
    return;
  }
  lines.push("Unknowns:");
  for (const item of report.unknowns.items) {
    lines.push(
      `  - [${item.severity.toUpperCase()}] ${item.category} ${item.file}:${item.position.line}:${item.position.column} — ${item.reason}`,
    );
  }
}

export function formatAnalyzeReportText(report: AnalyzeWorkspaceReport): string {
  const { summary } = report.dependencyGraph;
  const lines: string[] = [
    `Workspace: ${report.workspace.name} (${report.workspace.workspaceId})`,
    `Health: ${report.health.status}`,
    `Files: ${summary.fileCount} | Edges: ${summary.edgeCount} (runtime: ${summary.runtimeEdgeCount}, type-only: ${summary.typeOnlyEdgeCount})`,
    `Cycles: ${summary.cycleCount} (${summary.filesInCyclesCount} files) | Unknowns: ${report.unknowns.summary.total} (blocking: ${report.unknowns.summary.bySeverity.blocking}, warning: ${report.unknowns.summary.bySeverity.warning})`,
    `Hotspot Formula: ${report.dependencyGraph.hotspotFormula}`,
  ];

  appendCyclesSection(lines, report);

  const topHotspots = report.dependencyGraph.hotspots.slice(0, 5);
  if (topHotspots.length > 0) {
    lines.push("Top Hotspots:");
    for (const file of topHotspots) {
      lines.push(
        `  - ${file.path} (score=${file.hotspotScore}, loc=${file.effectiveLines}, fanIn=${file.fanIn}, fanOut=${file.fanOut}, inCycle=${file.inCycle})`,
      );
    }
  }

  appendUnknownsSection(lines, report);
  return `${lines.join("\n")}\n`;
}

export function formatJson(payload: unknown): string {
  return `${JSON.stringify(payload, null, 2)}\n`;
}
