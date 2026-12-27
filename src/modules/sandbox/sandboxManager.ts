import { createGitClient } from "../../platform/git-cli/gitClient.js";
import type { GitClient } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { validateDependencyStrategy } from "./domain/dependencyStrategy.js";
import {
  createInitialTransactionState,
  createTransactionStateMachine,
} from "./domain/transactionStateMachine.js";
import type {
  BeginTransactionInput,
  RecoverSandboxInput,
  RepoWriteLockHandle,
  RepoWriteLockPort,
  RevertCommittedShaInput,
  RevertCommittedShaResult,
  SandboxError,
  SandboxManagerOptions,
  SandboxRecoveryReport,
  StaleSandboxInventory,
  WorktreeDependencyContext,
} from "./domain/transactionTypes.js";
import {
  allocateManagedWorktreePath,
  createTransactionIdentity,
  generateTransactionId,
  resolveManagedTempRoot,
  safeRemoveManagedWorktreeDir,
} from "./managedTempRoot.js";
import { resolveCanonicalRepoIdentity, verifyMainRepoReadyForBegin } from "./repoPreflight.js";
import {
  acquireRepoWriteLock,
  createInMemoryRepoWriteLock,
  safeReleaseLock,
} from "./repoWriteLock.js";
import { inventoryStaleResourcesImpl } from "./sandboxInventory.js";
import { recoverStaleResourcesImpl } from "./sandboxMaintenanceOps.js";
import { revertCommittedShaImpl } from "./sandboxRevertOps.js";
import { createSandboxTransaction } from "./sandboxTransaction.js";
import type { SandboxTransaction } from "./sandboxTransaction.js";
import { resolveWorktreeDependencyContext } from "./worktreeDependencyResolver.js";

export interface SandboxManager {
  begin(input: BeginTransactionInput): Promise<Result<SandboxTransaction, SandboxError>>;
  inventoryStaleResources(
    workspacePath: string,
  ): Promise<Result<StaleSandboxInventory, SandboxError>>;
  recoverStaleResources(
    input: RecoverSandboxInput,
  ): Promise<Result<SandboxRecoveryReport, SandboxError>>;
  revertCommittedSha(
    input: RevertCommittedShaInput,
  ): Promise<Result<RevertCommittedShaResult, SandboxError>>;
}

async function beginTransactionImpl(
  gitClient: GitClient,
  lockPort: RepoWriteLockPort,
  managedTempRootOption: string | undefined,
  input: BeginTransactionInput,
): Promise<Result<SandboxTransaction, SandboxError>> {
  const strategyPlan = validateDependencyStrategy(input.dependencyStrategy, {
    ...(input.ecosystem !== undefined ? { ecosystem: input.ecosystem } : {}),
    ...(input.projectRootPath !== undefined ? { projectRootPath: input.projectRootPath } : {}),
  });
  if (!strategyPlan.ok) {
    return strategyPlan;
  }

  const repoIdentityResult = await resolveCanonicalRepoIdentity(
    gitClient,
    input.workspacePath,
    input.signal,
  );
  if (!repoIdentityResult.ok) {
    return repoIdentityResult;
  }
  const canonicalRepoRoot = repoIdentityResult.value.topLevelDir;
  const canonicalLockIdentity = repoIdentityResult.value.gitCommonDir;

  const dependencyResult = resolveWorktreeDependencyContext(strategyPlan.value, canonicalRepoRoot);
  if (!dependencyResult.ok) {
    return dependencyResult;
  }

  const managedRootResult = resolveManagedTempRoot(managedTempRootOption);
  if (!managedRootResult.ok) {
    return managedRootResult;
  }
  const canonicalManagedRoot = managedRootResult.value;

  const transactionId = generateTransactionId();
  const lockResult = acquireRepoWriteLock(lockPort, canonicalLockIdentity, transactionId);
  if (!lockResult.ok) {
    return lockResult;
  }
  const lockHandle = lockResult.value;

  let transferredOwnership = false;
  try {
    const prepared = await prepareWorktreeUnderLock({
      gitClient,
      canonicalRepoRoot,
      canonicalManagedRoot,
      transactionId,
      dependencyContext: dependencyResult.value,
      lockHandle,
      expectedBase: input.expectedBase,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    if (prepared.ok) {
      transferredOwnership = true;
    }
    return prepared;
  } finally {
    if (!transferredOwnership) {
      await safeReleaseLock(lockHandle);
    }
  }
}

async function prepareWorktreeUnderLock(params: {
  readonly gitClient: GitClient;
  readonly canonicalRepoRoot: string;
  readonly canonicalManagedRoot: string;
  readonly transactionId: string;
  readonly dependencyContext: WorktreeDependencyContext;
  readonly lockHandle: RepoWriteLockHandle;
  readonly expectedBase: BeginTransactionInput["expectedBase"];
  readonly signal?: AbortSignal;
}): Promise<Result<SandboxTransaction, SandboxError>> {
  const readyResult = await verifyMainRepoReadyForBegin(
    params.gitClient,
    params.canonicalRepoRoot,
    params.signal,
  );
  if (!readyResult.ok) {
    return readyResult;
  }

  const expected = params.expectedBase;
  if (expected && (readyResult.value.sha !== expected.sha ||
      (expected.branch !== undefined && readyResult.value.branch !== expected.branch))) {
    return err({
      code: "REVISION_MISMATCH",
      message: "Branch or HEAD changed since preflight. Re-plan against the current revision.",
    });
  }

  const identity = createTransactionIdentity(
    params.transactionId,
    readyResult.value.branch,
    readyResult.value.sha,
  );
  const allocated = allocateManagedWorktreePath(params.canonicalManagedRoot, identity.transactionId);
  if (!allocated.ok) {
    return allocated;
  }

  const stateMachine = createTransactionStateMachine(createInitialTransactionState(identity));
  const addResult = await params.gitClient.addWorktree({
    cwd: params.canonicalRepoRoot,
    worktreePath: allocated.value.worktreePath,
    branchName: identity.tempBranch,
    startPoint: identity.baseSha,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
  });
  if (!addResult.ok) {
    await safeRemoveManagedWorktreeDir(
      params.canonicalManagedRoot,
      allocated.value.worktreePath,
      params.signal,
    );
    return err({ code: "GIT_OPERATION_FAILED", message: addResult.error.message });
  }

  stateMachine.transition({
    ...identity,
    status: "prepared",
    worktreeHint: allocated.value.worktreeHint,
  });

  return ok(
    createSandboxTransaction({
      identity,
      canonicalRepoRoot: params.canonicalRepoRoot,
      canonicalManagedRoot: params.canonicalManagedRoot,
      worktreePath: allocated.value.worktreePath,
      worktreeHint: allocated.value.worktreeHint,
      dependencyContext: params.dependencyContext,
      stateMachine,
      gitClient: params.gitClient,
      lockHandle: params.lockHandle,
    }),
  );
}

export function createSandboxManagerWithGitClient(
  gitClient: GitClient,
  options?: SandboxManagerOptions,
): SandboxManager {
  const lockPort = options?.repoWriteLock ?? createInMemoryRepoWriteLock();
  const managedTempRoot = options?.managedTempRoot;

  return {
    begin: (input) => beginTransactionImpl(gitClient, lockPort, managedTempRoot, input),
    inventoryStaleResources: (workspacePath) =>
      inventoryStaleResourcesImpl(gitClient, lockPort, managedTempRoot, workspacePath),
    recoverStaleResources: (input) =>
      recoverStaleResourcesImpl(gitClient, lockPort, managedTempRoot, input),
    revertCommittedSha: (input) => revertCommittedShaImpl(gitClient, lockPort, input),
  };
}

export function createSandboxManager(options?: SandboxManagerOptions): SandboxManager {
  const gitClient = createGitClient({
    ...(options?.gitTimeoutMs !== undefined ? { timeoutMs: options.gitTimeoutMs } : {}),
    ...(options?.gitCleanupTimeoutMs !== undefined
      ? { cleanupTimeoutMs: options.gitCleanupTimeoutMs }
      : {}),
  });
  return createSandboxManagerWithGitClient(gitClient, options);
}
