import type {
  SetupClientReport,
  SetupTargetItemResult,
} from "../../workflows/setup/index.js";

function formatItemLines(item: SetupTargetItemResult): string[] {
  const lines: string[] = [];
  const location = item.configPath !== undefined ? ` (${item.configPath})` : "";
  lines.push(`- [${item.status.toUpperCase()}] ${item.client}${location}`);
  lines.push(`  Summary: ${item.summary}`);
  if (item.backupPath !== undefined) {
    lines.push(`  Backup: ${item.backupPath}`);
  }
  if (item.error?.diff !== undefined) {
    lines.push("  Existing entry:");
    for (const diffLine of item.error.diff.existingJson.split("\n")) {
      lines.push(`    ${diffLine}`);
    }
    lines.push("  Planned entry:");
    for (const diffLine of item.error.diff.plannedJson.split("\n")) {
      lines.push(`    ${diffLine}`);
    }
  }
  if (item.manualInstructions !== undefined) {
    lines.push("  Manual instructions:");
    for (const instrLine of item.manualInstructions.split("\n")) {
      lines.push(`    ${instrLine}`);
    }
  }
  return lines;
}

export function formatSetupReportText(report: SetupClientReport): string {
  const lines: string[] = [
    `Status: ${report.overallStatus}${report.dryRun ? " (dry-run)" : ""}`,
    `Server: ${report.serverName} -> ${report.serverEntry.command} ${report.serverEntry.args.join(" ")}`,
    `Counts: planned=${report.counts.planned}, written=${report.counts.written}, skipped=${report.counts.skipped}, failed=${report.counts.failed}`,
    "Targets:",
  ];

  for (const item of report.items) {
    lines.push(...formatItemLines(item));
  }

  return `${lines.join("\n")}\n`;
}
