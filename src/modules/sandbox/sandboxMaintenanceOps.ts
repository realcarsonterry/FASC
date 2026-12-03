import path from "node:path";
import type { GitClient, GitWorktreeRecord } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type {
  RecoverSandboxInput,
  RepoWriteLockInspection,
  RepoWriteLockPort,
  SandboxError,
  SandboxRecoveryReport,
} from "./domain/transactionTypes.js";
import {
  SANDBOX_BRANCH_PREFIX,
  generateTransactionId,
  isManagedSandboxBranch,
  isPathInsideManagedTempRoot,
  removeWorktreeWithRetry,
  resolveManagedTempRoot,
  safeRemoveManagedWorktreeDir,
} from "./managedTempRoot.js";
import { resolveCanonicalRepoRoot } from "./repoPreflight.js";
import { safeReleaseLock } from "./repoWriteLock.js";

function buildManualCommands(
  worktreeHints: readonly string[],
  branches: readonly string[],
): readonly string[] {
  const worktreeCmds =
    worktreeHints.length > 0
      ? [
          "git worktree list --porcelain",
          "git worktree remove --force <managed-worktree-path>",
          "git worktree prune",
        ]
      : [];
  return [...worktreeCmds, ...branches.map((branch) => `git branch -D ${branch}`)];
}

function classifyWorktreesForRecovery(
  worktrees: readonly GitWorktreeRecord[],
  canonicalManagedRoot: string,
): {
  readonly eligibleWorktrees: readonly GitWorktreeRecord[];
  readonly skippedUnmanagedCount: number;
} {
  const eligibleWorktrees: GitWorktreeRecord[] = [];
  let skippedUnmanagedCount = 0;

  for (const wt of worktrees) {
    const insideManaged = isPathInsideManagedTempRoot(canonicalManagedRoot, wt.path);
    const hasManagedBranch = wt.branch !== null && isManagedSandboxBranch(wt.branch);
    if (insideManaged && hasManagedBranch) {
      eligibleWorktrees.push(wt);
    } else if (insideManaged || hasManagedBranch) {
      skippedUnmanagedCount += 1;
    }
  }
  return { eligibleWorktrees, skippedUnmanagedCount };
}

async function applyRecoveryUnderLock(params: {
  readonly gitClient: GitClient;
  readonly canonicalRepoRoot: string;
  readonly canonicalManagedRoot: string;
  readonly eligibleWorktrees: readonly GitWorktreeRecord[];
  readonly managedBranches: readonly string[];
  readonly signal?: AbortSignal;
}): Promise<{
  readonly removedWorktrees: readonly string[];
  readonly deletedBranches: readonly string[];
  readonly prunedWorktrees: boolean;
  readonly warnings: readonly string[];
}> {
  const removedWorktrees: string[] = [];
  const deletedBranches: string[] = [];
  const warnings: string[] = [];

  for (const wt of params.eligibleWorktrees) {
    const hint = path.basename(wt.path);
    const rmWt = await removeWorktreeWithRetry(params.gitClient, {
      cwd: params.canonicalRepoRoot,
      worktreePath: wt.path,
      force: true,
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    });
    const rmDir = await safeRemoveManagedWorktreeDir(
      params.canonicalManagedRoot,
      wt.path,
      params.signal,
    );
    if (rmWt.ok && rmDir.ok) {
      removedWorktrees.push(hint);
    } else if (!rmWt.ok && rmDir.ok) {
      removedWorktrees.push(hint);
      warnings.push(`Worktree metadata cleanup warning for '${hint}': ${rmWt.error.message}`);
    } else if (!rmDir.ok) {
      warnings.push(`Failed to remove managed directory '${hint}': ${rmDir.error.message}`);
    }
  }

  const pruneResult = await params.gitClient.pruneWorktrees(params.canonicalRepoRoot, params.signal);
  if (!pruneResult.ok) {
    warnings.push(`git worktree prune warning: ${pruneResult.error.message}`);
  }

  for (const branch of params.managedBranches) {
    if (!isManagedSandboxBranch(branch)) {
      continue;
    }
    const del = await params.gitClient.deleteBranch({
      cwd: params.canonicalRepoRoot,
      branchName: branch,
      force: true,
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    });
    if (del.ok) {
      deletedBranches.push(branch);
    } else {
      warnings.push(`Failed to delete branch '${branch}': ${del.error.message}`);
    }
  }

  return { removedWorktrees, deletedBranches, prunedWorktrees: pruneResult.ok, warnings };
}

interface RecoverySnapshot {
  readonly canonicalRepoRoot: string;
  readonly canonicalManagedRoot: string;
  readonly lockStatusBefore: RepoWriteLockInspection;
  readonly eligibleWorktrees: readonly GitWorktreeRecord[];
  readonly managedBranches: readonly string[];
  readonly skippedUnmanagedCount: number;
}

async function collectRecoverySnapshot(
  gitClient: GitClient,
  lockPort: RepoWriteLockPort,
  managedTempRootOption: string | undefined,
  input: RecoverSandboxInput,
): Promise<Result<RecoverySnapshot, SandboxError>> {
  const repoRootResult = await resolveCanonicalRepoRoot(gitClient, input.workspacePath, input.signal);
  if (!repoRootResult.ok) {
    return repoRootResult;
  }
  const managedRootResult = resolveManagedTempRoot(managedTempRootOption);
  if (!managedRootResult.ok) {
    return managedRootResult;
  }
  const canonicalRepoRoot = repoRootResult.value;
  const canonicalManagedRoot = managedRootResult.value;
  const lockStatusBefore = lockPort.inspect(canonicalRepoRoot);
  if (lockStatusBefore.status === "active") {
    return err({
      code: "REPO_WRITE_LOCKED",
      message: "An active sandbox write lock is currently held; refusing to recover resources.",
    });
  }

  const worktreesResult = await gitClient.listWorktrees(canonicalRepoRoot, input.signal);
  if (!worktreesResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: worktreesResult.error.message });
  }
  const branchesResult = await gitClient.listBranches(canonicalRepoRoot, `${SANDBOX_BRANCH_PREFIX}*`, input.signal);
  if (!branchesResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: branchesResult.error.message });
  }
  const { eligibleWorktrees, skippedUnmanagedCount } = classifyWorktreesForRecovery(
    worktreesResult.value,
    canonicalManagedRoot,
  );
  return ok({
    canonicalRepoRoot,
    canonicalManagedRoot,
    lockStatusBefore,
    eligibleWorktrees,
    managedBranches: branchesResult.value.filter(isManagedSandboxBranch),
    skippedUnmanagedCount,
  });
}

export async function recoverStaleResourcesImpl(
  gitClient: GitClient,
  lockPort: RepoWriteLockPort,
  managedTempRootOption: string | undefined,
  input: RecoverSandboxInput,
): Promise<Result<SandboxRecoveryReport, SandboxError>> {
  const dryRun = input.dryRun !== false;
  const snapshotResult = await collectRecoverySnapshot(
    gitClient,
    lockPort,
    managedTempRootOption,
    input,
  );
  if (!snapshotResult.ok) {
    return snapshotResult;
  }
  const snap = snapshotResult.value;
  const plannedWorktrees = snap.eligibleWorktrees.map((wt) => path.basename(wt.path));
  const plannedStaleLockRelease = snap.lockStatusBefore.status === "stale_dead_pid";

  if (dryRun) {
    return ok({
      dryRun: true,
      lockStatusBefore: snap.lockStatusBefore,
      plannedWorktrees,
      plannedBranches: snap.managedBranches,
      plannedStaleLockRelease,
      removedWorktrees: [],
      deletedBranches: [],
      staleLockReleased: false,
      prunedWorktrees: false,
      skippedUnmanagedCount: snap.skippedUnmanagedCount,
      warnings: [],
      suggestedManualCommands: buildManualCommands(plannedWorktrees, snap.managedBranches),
    });
  }

  const staleLockReleased = plannedStaleLockRelease
    ? await lockPort.forceReleaseStale(snap.canonicalRepoRoot)
    : false;

  const lockHandle = lockPort.tryAcquire(snap.canonicalRepoRoot, `recover_${generateTransactionId()}`);
  if (lockHandle === null) {
    return err({
      code: "REPO_WRITE_LOCKED",
      message: "Another sandbox write transaction acquired the lock concurrently.",
    });
  }

  try {
    const applied = await applyRecoveryUnderLock({
      gitClient,
      canonicalRepoRoot: snap.canonicalRepoRoot,
      canonicalManagedRoot: snap.canonicalManagedRoot,
      eligibleWorktrees: snap.eligibleWorktrees,
      managedBranches: snap.managedBranches,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    return ok({
      dryRun: false,
      lockStatusBefore: snap.lockStatusBefore,
      plannedWorktrees,
      plannedBranches: snap.managedBranches,
      plannedStaleLockRelease,
      ...applied,
      staleLockReleased,
      skippedUnmanagedCount: snap.skippedUnmanagedCount,
      suggestedManualCommands: [],
    });
  } finally {
    await safeReleaseLock(lockHandle);
  }
}
