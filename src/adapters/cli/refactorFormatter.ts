import type { SafeRefactorOutcome } from "../../workflows/execute-safe-step/index.js";
import { appendTypeCheckGateDetailLines } from "./typecheckFormatHelper.js";

function appendGateLines(outcome: SafeRefactorOutcome, lines: string[]): void {
  if (!("gateReport" in outcome) || outcome.gateReport === null) {
    return;
  }
  const { gateReport } = outcome;
  lines.push(`Verification: ${gateReport.decision} — ${gateReport.decisionReason}`);
  for (const gate of gateReport.gates) {
    lines.push(
      `  - ${gate.gateId}: [${gate.status.toUpperCase()}] (${gate.reasonCode}) ${gate.summary}`,
    );
    appendTypeCheckGateDetailLines(gate, lines, "    ");
    if (gate.details.kind === "architecture_fitness" && gate.details.structuralGoalEvaluation !== undefined) {
      const ev = gate.details.structuralGoalEvaluation;
      lines.push(
        `    StructuralGoal [${ev.goal.intent}/${ev.goal.metric}]: met=${String(ev.met)} baseline=${String(ev.goal.baseline)} candidate=${ev.candidateValue !== null ? String(ev.candidateValue) : "n/a"} delta=${ev.delta !== null ? String(ev.delta) : "n/a"} — ${ev.detail}`,
      );
    }
  }
}

function appendApprovalLines(outcome: SafeRefactorOutcome, lines: string[]): void {
  if (outcome.approvals.length > 0) {
    lines.push("Approvals Evaluated:");
    for (const item of outcome.approvals) {
      lines.push(`  - ${item.unknownId} (${item.file}): [${item.status}] ${item.reason}`);
    }
  }
  if (outcome.status === "blocked" && outcome.approvalRequest !== undefined) {
    lines.push(`Approval Request (autoApproved=false): ${outcome.approvalRequest.summary}`);
    for (const req of outcome.approvalRequest.items) {
      const b = req.binding;
      lines.push(
        `  - ${b.operation} ${b.file} | project=${b.projectId} | revision=${b.revision} | fingerprint=${b.contentFingerprint ?? "unavailable"} | entryRole=${req.entryRole} | consumers=${String(req.consumers.length)} | risks=[${b.riskReasons.join(", ")}]`,
      );
      for (const riskSummary of req.riskSummaries) {
        lines.push(`      * ${riskSummary}`);
      }
    }
  }
}

function appendCleanupAndRecoveryLines(outcome: SafeRefactorOutcome, lines: string[]): void {
  if (outcome.status === "committed_with_cleanup_warning") {
    lines.push(
      "[WARNING] Commit was merged onto main, but sandbox cleanup did not finish cleanly. Do NOT assume rollback.",
    );
  }
  if (outcome.cleanupDiagnostics.length > 0) {
    lines.push("Cleanup Diagnostics:");
    for (const diag of outcome.cleanupDiagnostics) {
      lines.push(`  - [${diag.severity.toUpperCase()}] (${diag.stage}) ${diag.message}`);
    }
  }
  if ("manualRecovery" in outcome && outcome.manualRecovery !== null) {
    lines.push(
      `Manual Recovery (branch=${outcome.manualRecovery.tempBranch}, worktree=${outcome.manualRecovery.worktreeRelativeHint}):`,
    );
    for (const cmd of outcome.manualRecovery.suggestedCommands) {
      lines.push(`  $ ${cmd}`);
    }
  }
}

export function formatSafeRefactorOutcomeText(outcome: SafeRefactorOutcome): string {
  const lines: string[] = [
    `Status: ${outcome.status}`,
    `Evidence ID: ${outcome.evidenceId}`,
  ];

  if (outcome.workspace !== null) {
    lines.push(`Workspace: ${outcome.workspace.name} (${outcome.workspace.workspaceId})`);
  }

  if (outcome.plan !== null) {
    if (outcome.plan.operation === "moveSymbol") {
      lines.push(
        `Plan: move ${outcome.plan.symbolName} (${outcome.plan.sourceFile} -> ${outcome.plan.targetFile}) | fingerprint=${outcome.plan.planFingerprint}`,
      );
      lines.push(`Planned Files: ${outcome.plan.fileChanges.map((c) => `${c.action}:${c.file}`).join(", ")}`);
    } else if (outcome.plan.operation === "renameSymbol") {
      lines.push(
        `Plan: rename ${outcome.plan.symbolName} -> ${outcome.plan.newName} (${outcome.plan.sourceFile}, ${String(outcome.plan.edits.length)} edits) | fingerprint=${outcome.plan.planFingerprint}`,
      );
      if (outcome.plan.affectsPublicApi) {
        lines.push(
          `[WARNING] Public API entry file(s) affected: ${outcome.plan.publicApiEntryFilesAffected.join(", ")} (subject to PublicApiGate verification).`,
        );
      }
      lines.push(`Planned Files: ${outcome.plan.fileChanges.map((c) => `${c.action}:${c.file}`).join(", ")}`);
    } else if (outcome.plan.operation === "extractFunction") {
      lines.push(
        `Plan: extract ${outcome.plan.newFunctionName} from ${outcome.plan.containerName} (${outcome.plan.sourceFile}:${String(outcome.plan.startLine)}-${String(outcome.plan.endLine)}, ${String(outcome.plan.parameters.length)} param(s), return=${outcome.plan.returnSpec.kind}) | fingerprint=${outcome.plan.planFingerprint}`,
      );
      lines.push(`Planned Files: ${outcome.plan.fileChanges.map((c) => `${c.action}:${c.file}`).join(", ")}`);
    } else if (outcome.plan.operation === "compositeChangeset") {
      lines.push(
        `Plan: compositeChangeset (${outcome.plan.intent}, ${String(outcome.plan.steps.length)} steps, ${String(outcome.plan.affectedFiles.length)} files) | fingerprint=${outcome.plan.planFingerprint}`,
      );
      lines.push(`Planned Steps: ${outcome.plan.orderedStepIds.join(" -> ")}`);
    } else {
      const { blastRadiusSummary: br } = outcome.plan;
      lines.push(
        `Plan: verifiedPatch (${outcome.plan.mode}/${outcome.plan.intent}, ${String(br.fileCount)} files, ${String(br.totalChangedLines)} changed lines) | fingerprint=${outcome.plan.planFingerprint}`,
      );
      lines.push(`Planned Operations: ${outcome.plan.operations.map((op) => `${op.kind}:${op.path}`).join(", ")}`);
    }
  }

  if (outcome.status === "committed" || outcome.status === "committed_with_cleanup_warning") {
    lines.push(`Base SHA: ${outcome.baseSha} -> Merged SHA: ${outcome.mergedCommitSha}`);
  } else if ("reason" in outcome) {
    lines.push(`Reason [${outcome.reason.code}]: ${outcome.reason.message}`);
  }

  appendApprovalLines(outcome, lines);
  appendGateLines(outcome, lines);
  appendCleanupAndRecoveryLines(outcome, lines);

  if (outcome.limitations.length > 0) {
    lines.push("Limitations:");
    for (const limitation of outcome.limitations) {
      lines.push(`  - ${limitation}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
