import type {
  SafeRollbackReport,
  SandboxRecoverWorkflowReport,
  SandboxStatusReport,
} from "../../workflows/sandbox-maintenance/index.js";

export function formatSandboxStatusText(report: SandboxStatusReport): string {
  const { inventory, workspace } = report;
  const lines: string[] = [
    `Sandbox Status: ${workspace.name} (${workspace.workspaceId})`,
    `Write Lock: ${inventory.lockStatus.status}${
      inventory.lockStatus.pid !== undefined ? ` (pid=${inventory.lockStatus.pid})` : ""
    }${inventory.lockStatus.ownerId !== undefined ? ` owner=${inventory.lockStatus.ownerId}` : ""}`,
    `Managed Worktrees: ${inventory.managedWorktrees.length}`,
  ];
  for (const wt of inventory.managedWorktrees) {
    lines.push(
      `  - ${wt.worktreeRelativeHint} branch=${wt.branch ?? "detached"} active=${wt.isActiveTransaction} prunable=${wt.prunable}`,
    );
  }
  lines.push(`Managed Branches: ${inventory.managedBranches.length}`);
  for (const branch of inventory.managedBranches) {
    lines.push(`  - ${branch}`);
  }
  return `${lines.join("\n")}\n`;
}

export function formatSandboxRecoverText(report: SandboxRecoverWorkflowReport): string {
  const { recovery, workspace } = report;
  const modeLabel = recovery.dryRun ? "DRY-RUN (no changes made)" : "APPLIED";
  const lines: string[] = [
    `Sandbox Recover [${modeLabel}]: ${workspace.name} (${workspace.workspaceId})`,
    `Lock Before: ${recovery.lockStatusBefore.status}`,
    `Planned Worktrees: ${recovery.plannedWorktrees.length}, Planned Branches: ${recovery.plannedBranches.length}, Stale Lock Release: ${recovery.plannedStaleLockRelease}`,
  ];
  if (!recovery.dryRun) {
    lines.push(
      `Removed Worktrees: ${recovery.removedWorktrees.length}, Deleted Branches: ${recovery.deletedBranches.length}, Pruned: ${recovery.prunedWorktrees}, Stale Lock Released: ${recovery.staleLockReleased}`,
    );
  }
  if (recovery.skippedUnmanagedCount > 0) {
    lines.push(`Skipped Unmanaged Entries: ${recovery.skippedUnmanagedCount}`);
  }
  for (const warning of recovery.warnings) {
    lines.push(`Warning: ${warning}`);
  }
  if (recovery.suggestedManualCommands.length > 0) {
    lines.push("Manual Commands:");
    for (const cmd of recovery.suggestedManualCommands) {
      lines.push(`  ${cmd}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function formatSafeRollbackText(report: SafeRollbackReport): string {
  const modeLabel = report.dryRun ? "DRY-RUN (no changes made)" : "APPLIED";
  const lines: string[] = [
    `Safe Rollback [${modeLabel}]: ${report.workspace.name} (${report.workspace.workspaceId})`,
    `Original Evidence: ${report.originalEvidenceId}`,
    `Target Commit: ${report.targetCommitSha}`,
    `Branch: ${report.baseBranch} (base=${report.baseSha})`,
  ];
  if (!report.dryRun) {
    lines.push(`Revert Commit: ${report.revertCommitSha ?? "none"}`);
    lines.push(`Rollback Evidence: ${report.rollbackEvidenceId ?? "none"}`);
  }
  return `${lines.join("\n")}\n`;
}
