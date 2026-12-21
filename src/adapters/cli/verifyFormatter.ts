import type { VerifyWorkspaceReport } from "../../workflows/verify-workspace/index.js";
import { appendTypeCheckGateDetailLines } from "./typecheckFormatHelper.js";

export function formatVerifyReportText(report: VerifyWorkspaceReport): string {
  const { verification } = report;
  const { summary } = verification;
  const lines: string[] = [
    `Workspace: ${report.workspace.name} (${report.workspace.workspaceId})`,
    `Health: ${report.health.status} | Decision: ${verification.decision}`,
    `Reason: ${verification.decisionReason}`,
    `Gates: total=${String(summary.totalGates)} | passed=${String(summary.passed)} | failed=${String(summary.failed)} | needs_approval=${String(summary.needsApproval)} | skipped=${String(summary.skipped)} | inconclusive=${String(summary.inconclusive)}`,
    "Gate Results:",
  ];

  for (const gate of verification.gates) {
    lines.push(
      `  - ${gate.gateId}: [${gate.status.toUpperCase()}] (${gate.reasonCode}, ${String(gate.durationMs)}ms) ${gate.summary}`,
    );
    appendTypeCheckGateDetailLines(gate, lines);
    for (const warning of gate.warnings) {
      lines.push(`      warning: ${warning}`);
    }
  }

  if (verification.limitations.length > 0) {
    lines.push("Limitations:");
    for (const item of verification.limitations) {
      lines.push(`  - ${item}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
