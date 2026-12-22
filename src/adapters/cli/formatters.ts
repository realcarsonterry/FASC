import type {
  AnalyzeWorkspaceReport,
  DiscoverWorkspaceReport,
  DoctorWorkspaceReport,
} from "../../workflows/analyze-workspace/index.js";
import { appendDoctorGatePlanLines } from "./doctorGatePlanFormatter.js";

function formatRevisionLine(report: DoctorWorkspaceReport["descriptor"]["revision"]): string {
  if (report.kind === "git") {
    const dirtyTag = report.dirty ? "dirty" : "clean";
    return `git:${report.value.slice(0, 12)} (${report.gitScope}, ${dirtyTag})`;
  }
  return `content-hash:${report.value} (degraded: ${report.degradedReason})`;
}

export function formatDoctorReportText(report: DoctorWorkspaceReport): string {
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

  if (report.gatePlan !== undefined) {
    appendDoctorGatePlanLines(report.gatePlan, lines);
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
  const { summary } = report.unknowns;
  if (summary.truncatedCount !== undefined && summary.truncatedCount > 0) {
    lines.push(
      `Unknowns (showing ${summary.returnedCount ?? report.unknowns.items.length} of ${summary.matchedCount ?? summary.total}, total=${summary.totalCount ?? summary.total}, truncated=${summary.truncatedCount}):`,
    );
  } else if (report.unknowns.items.length === 0) {
    lines.push("Unknowns: none");
    return;
  } else {
    lines.push("Unknowns:");
  }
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

export function formatDiscoverReportText(report: DiscoverWorkspaceReport): string {
  const lines: string[] = [
    `Workspace: ${report.workspace.name} (${report.workspace.workspaceId})`,
    `Health: ${report.health.status} | Projects: ${String(report.projects.length)} | Contracts: ${String(report.contracts.assets.length)}`,
    `Scanned Files: ${String(report.stackInventory.totalFiles)}`,
  ];
  if (report.projects.length > 0) {
    lines.push("Project Units:");
    for (const unit of report.projects) {
      lines.push(`  - ${unit.projectId} [${unit.language}] root=${unit.rootPath}`);
    }
  }
  if (report.stackInventory.languages.length > 0) {
    lines.push("Languages:");
    for (const lang of report.stackInventory.languages.slice(0, 10)) {
      lines.push(
        `  - ${lang.displayName}: ${String(lang.fileCount)} files (${(lang.ratio * 100).toFixed(1)}%, ${lang.supportLevel})`,
      );
    }
  }
  if (report.stackInventory.frameworks.length > 0) {
    lines.push("Stack Fingerprints:");
    for (const fw of report.stackInventory.frameworks) {
      lines.push(`  - ${fw.name} (${fw.category}, ${fw.supportLevel}) via ${fw.evidenceFile}`);
    }
  }
  if (report.contracts.assets.length > 0) {
    lines.push("Contracts:");
    for (const asset of report.contracts.assets) {
      lines.push(`  - [${asset.kind}] ${asset.path} (${String(asset.symbols.length)} symbols)`);
    }
  }
  if (report.unmanagedPaths.length > 0) {
    lines.push(`Unmanaged Paths: ${report.unmanagedPaths.join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}

export function formatJson(payload: unknown): string {
  return `${JSON.stringify(payload, null, 2)}\n`;
}
