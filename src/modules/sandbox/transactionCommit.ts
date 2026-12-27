import { checkCommitIdentity, checkMeasuredIndex } from "./measuredCommit.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { GitClient, GitCliError } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { TransactionStateMachine } from "./domain/transactionStateMachine.js";
import type {
  CommitOutcome,
  CommitTransactionInput,
  SandboxError,
  TransactionIdentity,
  WorktreeDependencyContext,
} from "./domain/transactionTypes.js";
import {
  buildManualRecoveryInfo,
  isManagedSandboxBranch,
  removeWorktreeWithRetry,
  safeRemoveManagedWorktreeDir,
} from "./managedTempRoot.js";
import { safeReleaseLock } from "./repoWriteLock.js";
import type { RepoWriteLockHandle } from "./repoWriteLock.js";

export interface CreateSandboxTransactionParams {
  readonly identity: TransactionIdentity;
  readonly canonicalRepoRoot: string;
  readonly canonicalManagedRoot: string;
  readonly worktreePath: string;
  readonly worktreeHint: string;
  readonly dependencyContext: WorktreeDependencyContext;
  readonly stateMachine: TransactionStateMachine;
  readonly gitClient: GitClient;
  readonly lockHandle: RepoWriteLockHandle;
}

function mapGitCommitError(error: GitCliError): SandboxError {
  if (error.code === "NOTHING_TO_COMMIT") {
    return { code: "NOTHING_TO_COMMIT", message: error.message };
  }
  if (error.code === "INVALID_GIT_ARGUMENT") {
    return { code: "INVALID_STAGED_PATHS", message: error.message };
  }
  return { code: "GIT_OPERATION_FAILED", message: error.message };
}

function validateStagedPathsInsideWorktree(
  worktreePath: string,
  stagedPaths: readonly WorkspacePath[],
): Result<readonly string[], SandboxError> {
  if (stagedPaths.length === 0) {
    return err({
      code: "INVALID_STAGED_PATHS",
      message: "Commit requires at least one explicit workspace-relative file path.",
    });
  }

  const boundaryResult = createWorkspaceBoundary(worktreePath);
  if (!boundaryResult.ok) {
    return err({ code: "INVALID_WORKSPACE", message: boundaryResult.error.message });
  }

  const validated: string[] = [];
  for (const stagedPath of stagedPaths) {
    const resolved = boundaryResult.value.resolveInside(stagedPath);
    if (!resolved.ok) {
      return err({
        code: "INVALID_STAGED_PATHS",
        message: `Staged path '${stagedPath}' is outside the sandbox worktree boundary.`,
      });
    }
    validated.push(resolved.value.workspacePath);
  }
  return ok(validated);
}

async function checkMainWorkingTreeClean(
  gitClient: GitClient,
  canonicalRepoRoot: string,
  signal?: AbortSignal,
): Promise<Result<void, SandboxError>> {
  const statusResult = await gitClient.getStatus(canonicalRepoRoot, signal);
  if (!statusResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: statusResult.error.message });
  }
  if (statusResult.value.length > 0) {
    return err({
      code: "DIRTY_WORKSPACE",
      message: "Main working tree has uncommitted changes; refusing to merge.",
      dirtyPaths: statusResult.value.map((entry) => entry.path),
    });
  }
  return ok(undefined);
}

async function verifyMainBranchNotDrifted(
  params: CreateSandboxTransactionParams,
  signal?: AbortSignal,
): Promise<
  Result<
    | { readonly drifted: false }
    | {
        readonly drifted: true;
        readonly observedBranch: string | null;
        readonly observedHeadSha: string;
        readonly reason: string;
      },
    SandboxError
  >
> {
  const headResult = await params.gitClient.getHeadState(params.canonicalRepoRoot, signal);
  if (!headResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: headResult.error.message });
  }
  const head = headResult.value;
  if (head.detached) {
    return ok({
      drifted: true,
      observedBranch: null,
      observedHeadSha: head.sha,
      reason: "Main repository entered detached HEAD during transaction.",
    });
  }
  if (head.branch !== params.identity.baseBranch) {
    return ok({
      drifted: true,
      observedBranch: head.branch,
      observedHeadSha: head.sha,
      reason: `Main repository switched branch from '${params.identity.baseBranch}' to '${head.branch}'.`,
    });
  }
  if (head.sha !== params.identity.baseSha) {
    return ok({
      drifted: true,
      observedBranch: head.branch,
      observedHeadSha: head.sha,
      reason: "Main branch HEAD advanced during transaction; refusing to overwrite or rebase.",
    });
  }
  return ok({ drifted: false });
}

async function runPostMergeCleanup(
  params: CreateSandboxTransactionParams,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const cleanupErrors: string[] = [];

  const removeWt = await removeWorktreeWithRetry(params.gitClient, {
    cwd: params.canonicalRepoRoot,
    worktreePath: params.worktreePath,
    force: true,
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!removeWt.ok) {
    cleanupErrors.push(`worktree remove failed: ${removeWt.error.message}`);
  } else {
    const dirCleanup = await safeRemoveManagedWorktreeDir(
      params.canonicalManagedRoot,
      params.worktreePath,
      signal,
    );
    if (!dirCleanup.ok) {
      cleanupErrors.push(dirCleanup.error.message);
    }
  }

  if (isManagedSandboxBranch(params.identity.tempBranch)) {
    const deleteBranch = await params.gitClient.deleteBranch({
      cwd: params.canonicalRepoRoot,
      branchName: params.identity.tempBranch,
      force: false,
      ...(signal !== undefined ? { signal } : {}),
    });
    if (!deleteBranch.ok) {
      cleanupErrors.push(`branch delete failed: ${deleteBranch.error.message}`);
    }
  }

  return cleanupErrors;
}

async function finalizeMergedTransaction(
  params: CreateSandboxTransactionParams,
  mergedCommitSha: string,
  signal?: AbortSignal,
): Promise<Result<CommitOutcome, SandboxError>> {
  try {
    const cleanupErrors = await runPostMergeCleanup(params, signal);
    if (cleanupErrors.length === 0) {
      const committedState = params.stateMachine.transition({
        ...params.identity,
        status: "committed",
        mergedCommitSha,
      });
      return ok({ kind: "committed", state: committedState });
    }

    const pendingState = params.stateMachine.transition({
      ...params.identity,
      status: "committed_with_cleanup_pending",
      mergedCommitSha,
      cleanupErrors,
      manualRecovery: buildManualRecoveryInfo(
        params.identity.tempBranch,
        params.worktreeHint,
        true,
      ),
    });
    return ok({ kind: "committed_with_cleanup_pending", state: pendingState });
  } finally {
    await safeReleaseLock(params.lockHandle);
  }
}

async function finishFastForwardMerge(
  verifiedSha: string,
  params: CreateSandboxTransactionParams,
  signal?: AbortSignal,
): Promise<Result<CommitOutcome, SandboxError>> {
  const driftCheck = await verifyMainBranchNotDrifted(params, signal);
  if (!driftCheck.ok) {
    return driftCheck;
  }
  if (driftCheck.value.drifted) {
    const conflictState = params.stateMachine.transition({
      ...params.identity,
      status: "merge_conflict",
      worktreeHint: params.worktreeHint,
      observedBranch: driftCheck.value.observedBranch,
      observedHeadSha: driftCheck.value.observedHeadSha,
      reason: driftCheck.value.reason,
    });
    return ok({ kind: "merge_conflict", state: conflictState });
  }

  const preMergeClean = await checkMainWorkingTreeClean(
    params.gitClient,
    params.canonicalRepoRoot,
    signal,
  );
  if (!preMergeClean.ok) {
    return preMergeClean;
  }

  const mergeResult = await params.gitClient.mergeFastForwardOnly({
    cwd: params.canonicalRepoRoot,
    sourceBranch: verifiedSha,
    ...(signal !== undefined ? { signal } : {}),
  });

  if (!mergeResult.ok) {
    if (mergeResult.error.code === "FF_MERGE_FAILED") {
      const headNow = await params.gitClient.getHeadState(params.canonicalRepoRoot, signal);
      const observedBranch = headNow.ok && !headNow.value.detached ? headNow.value.branch : null;
      const observedHeadSha = headNow.ok ? headNow.value.sha : params.identity.baseSha;
      const conflictState = params.stateMachine.transition({
        ...params.identity,
        status: "merge_conflict",
        worktreeHint: params.worktreeHint,
        observedBranch,
        observedHeadSha,
        reason: mergeResult.error.message,
      });
      return ok({ kind: "merge_conflict", state: conflictState });
    }
    return err({ code: "GIT_OPERATION_FAILED", message: mergeResult.error.message });
  }

  return finalizeMergedTransaction(params, mergeResult.value.headSha, signal);
}

export async function executeCommitWorkflow(
  params: CreateSandboxTransactionParams,
  input: CommitTransactionInput,
): Promise<Result<CommitOutcome, SandboxError>> {
  const currentState = params.stateMachine.getState();
  if (currentState.status !== "verified") {
    return err({
      code: "INVALID_TRANSACTION_STATE",
      message: `Cannot commit transaction in state '${currentState.status}'; expected 'verified'.`,
    });
  }
  if (input.commitMessage.trim().length === 0) {
    return err({ code: "INVALID_STAGED_PATHS", message: "Commit message must not be empty." });
  }

  const stagedValidation = validateStagedPathsInsideWorktree(params.worktreePath, input.stagedPaths);
  if (!stagedValidation.ok) {
    return stagedValidation;
  }

  const preCleanCheck = await checkMainWorkingTreeClean(
    params.gitClient,
    params.canonicalRepoRoot,
    input.signal,
  );
  if (!preCleanCheck.ok) {
    return preCleanCheck;
  }

  params.stateMachine.transition({
    ...params.identity,
    status: "committing",
    worktreeHint: params.worktreeHint,
  });

  const stageResult = await params.gitClient.stagePaths({
    cwd: params.worktreePath,
    relativePaths: stagedValidation.value,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!stageResult.ok) {
    return err(mapGitCommitError(stageResult.error));
  }

  const checked = await checkMeasuredIndex(params, input);
  if (!checked.ok) return checked;
  const commitResult = await params.gitClient.commit({
    cwd: params.worktreePath,
    message: input.commitMessage,
    ...(input.authorName !== undefined ? { authorName: input.authorName } : {}),
    ...(input.authorEmail !== undefined ? { authorEmail: input.authorEmail } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!commitResult.ok) {
    return err(mapGitCommitError(commitResult.error));
  }

  const sha = commitResult.value.sha;
  const verified = await checkCommitIdentity(params, sha, checked.value, input.signal);
  if (!verified.ok) return verified;
  return finishFastForwardMerge(sha, params, input.signal);
}
