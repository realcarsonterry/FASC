import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type {
  CommitOutcome,
  CommitTransactionInput,
  SandboxError,
  SandboxTransactionState,
  WorktreeDependencyContext,
} from "./domain/transactionTypes.js";
import {
  buildManualRecoveryInfo,
  isManagedSandboxBranch,
  removeWorktreeWithRetry,
  safeRemoveManagedWorktreeDir,
} from "./managedTempRoot.js";
import { safeReleaseLock } from "./repoWriteLock.js";
import { executeCommitWorkflow } from "./transactionCommit.js";
import type { CreateSandboxTransactionParams } from "./transactionCommit.js";

export type { CreateSandboxTransactionParams } from "./transactionCommit.js";

export interface SandboxTransaction {
  readonly id: string;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly tempBranch: string;
  readonly worktreePath: string;
  readonly dependencyContext: WorktreeDependencyContext;
  getState(): SandboxTransactionState;
  markExecuting(): SandboxTransactionState;
  markVerified(): SandboxTransactionState;
  commit(input: CommitTransactionInput): Promise<Result<CommitOutcome, SandboxError>>;
  rollback(): Promise<Result<SandboxTransactionState, SandboxError>>;
}

async function runRollbackCleanup(
  params: CreateSandboxTransactionParams,
): Promise<Result<readonly string[], SandboxError>> {
  const warnings: string[] = [];
  const removeWt = await removeWorktreeWithRetry(params.gitClient, {
    cwd: params.canonicalRepoRoot,
    worktreePath: params.worktreePath,
    force: true,
  });
  if (!removeWt.ok) {
    warnings.push(removeWt.error.message);
  }

  const dirRemoval = await safeRemoveManagedWorktreeDir(
    params.canonicalManagedRoot,
    params.worktreePath,
  );
  if (!dirRemoval.ok) {
    return dirRemoval;
  }

  if (isManagedSandboxBranch(params.identity.tempBranch)) {
    const deleteBranch = await params.gitClient.deleteBranch({
      cwd: params.canonicalRepoRoot,
      branchName: params.identity.tempBranch,
      force: true,
    });
    if (!deleteBranch.ok) {
      warnings.push(deleteBranch.error.message);
    }
  }

  return ok(warnings);
}

async function executeRollbackWorkflow(
  params: CreateSandboxTransactionParams,
): Promise<Result<SandboxTransactionState, SandboxError>> {
  const current = params.stateMachine.getState();
  if (current.status === "rolled_back") {
    await safeReleaseLock(params.lockHandle);
    return ok(current);
  }
  if (current.status === "committed" || current.status === "committed_with_cleanup_pending") {
    return err({
      code: "INVALID_TRANSACTION_STATE",
      message: "Cannot roll back a transaction that has already been committed.",
    });
  }
  if (current.status === "failed") {
    await safeReleaseLock(params.lockHandle);
    return err({
      code: "INVALID_TRANSACTION_STATE",
      message: "Cannot roll back a transaction in terminal 'failed' state.",
    });
  }

  params.stateMachine.transition({
    ...params.identity,
    status: "rolling_back",
    fromStatus: current.status,
  });

  try {
    const cleanupResult = await runRollbackCleanup(params);
    if (!cleanupResult.ok) {
      const recovery = buildManualRecoveryInfo(
        params.identity.tempBranch,
        params.worktreeHint,
        false,
      );
      params.stateMachine.transition({
        ...params.identity,
        status: "failed",
        fromStatus: "rolling_back",
        reason: cleanupResult.error.message,
        manualRecovery: recovery,
      });
      return err({ ...cleanupResult.error, recovery });
    }

    const rolledBack = params.stateMachine.transition({
      ...params.identity,
      status: "rolled_back",
      cleanupWarnings: cleanupResult.value,
    });
    return ok(rolledBack);
  } finally {
    await safeReleaseLock(params.lockHandle);
  }
}

export function createSandboxTransaction(
  params: CreateSandboxTransactionParams,
): SandboxTransaction {
  return {
    id: params.identity.transactionId,
    baseBranch: params.identity.baseBranch,
    baseSha: params.identity.baseSha,
    tempBranch: params.identity.tempBranch,
    worktreePath: params.worktreePath,
    dependencyContext: params.dependencyContext,
    getState: () => params.stateMachine.getState(),
    markExecuting: () =>
      params.stateMachine.transition({
        ...params.identity,
        status: "executing",
        worktreeHint: params.worktreeHint,
      }),
    markVerified: () =>
      params.stateMachine.transition({
        ...params.identity,
        status: "verified",
        worktreeHint: params.worktreeHint,
      }),
    commit: (input) => executeCommitWorkflow(params, input),
    rollback: () => executeRollbackWorkflow(params),
  };
}
