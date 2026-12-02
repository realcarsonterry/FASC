import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { createGitClient } from "../../platform/git-cli/gitClient.js";
import type { GitClient, GitCliError } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { validateDependencyStrategy } from "./domain/dependencyStrategy.js";
import {
  createInitialTransactionState,
  createTransactionStateMachine,
} from "./domain/transactionStateMachine.js";
import type {
  BeginTransactionInput,
  SandboxError,
  SandboxManagerOptions,
  StaleSandboxInventory,
  StaleWorktreeEntry,
} from "./domain/transactionTypes.js";
import {
  SANDBOX_BRANCH_PREFIX,
  allocateManagedWorktreePath,
  createTransactionIdentity,
  generateTransactionId,
  isManagedSandboxBranch,
  isPathInsideManagedTempRoot,
  resolveManagedTempRoot,
  safeRemoveManagedWorktreeDir,
} from "./managedTempRoot.js";
import { createRepoWriteLockRegistry } from "./repoWriteLock.js";
import type { RepoWriteLockRegistry } from "./repoWriteLock.js";
import { createSandboxTransaction } from "./sandboxTransaction.js";
import type { SandboxTransaction } from "./sandboxTransaction.js";
import { resolveWorktreeDependencyContext } from "./worktreeDependencyResolver.js";

export interface SandboxManager {
  begin(input: BeginTransactionInput): Promise<Result<SandboxTransaction, SandboxError>>;
  inventoryStaleResources(
    workspacePath: string,
  ): Promise<Result<StaleSandboxInventory, SandboxError>>;
}

function mapRepoLookupError(error: GitCliError): SandboxError {
  if (error.code === "NOT_A_GIT_REPOSITORY") {
    return { code: "NOT_A_GIT_REPOSITORY", message: error.message };
  }
  return { code: "GIT_OPERATION_FAILED", message: error.message };
}

function canonicalizePath(targetPath: string): string {
  try {
    return fs.realpathSync.native(path.resolve(targetPath));
  } catch {
    return path.resolve(targetPath);
  }
}

async function resolveCanonicalRepoRoot(
  gitClient: GitClient,
  workspacePath: string,
  signal?: AbortSignal,
): Promise<Result<string, SandboxError>> {
  const boundaryResult = createWorkspaceBoundary(workspacePath);
  if (!boundaryResult.ok) {
    return err({ code: "INVALID_WORKSPACE", message: boundaryResult.error.message });
  }
  const repoRootResult = await gitClient.resolveRepoRoot(boundaryResult.value.canonicalRoot, signal);
  if (!repoRootResult.ok) {
    return err(mapRepoLookupError(repoRootResult.error));
  }
  return ok(canonicalizePath(repoRootResult.value.topLevelDir));
}

async function beginTransactionImpl(
  gitClient: GitClient,
  lockRegistry: RepoWriteLockRegistry,
  managedTempRootOption: string | undefined,
  input: BeginTransactionInput,
): Promise<Result<SandboxTransaction, SandboxError>> {
  const strategyPlan = validateDependencyStrategy(input.dependencyStrategy);
  if (!strategyPlan.ok) {
    return strategyPlan;
  }

  const repoRootResult = await resolveCanonicalRepoRoot(gitClient, input.workspacePath, input.signal);
  if (!repoRootResult.ok) {
    return repoRootResult;
  }
  const canonicalRepoRoot = repoRootResult.value;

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
  const lockHandle = lockRegistry.tryAcquire(canonicalRepoRoot, transactionId);
  if (lockHandle === null) {
    return err({
      code: "REPO_WRITE_LOCKED",
      message: "Another sandbox write transaction is already active for this repository.",
    });
  }

  let transferredOwnership = false;
  try {
    const prepared = await prepareWorktreeUnderLock({
      gitClient,
      canonicalRepoRoot,
      canonicalManagedRoot,
      transactionId,
      dependencyContext: dependencyResult.value,
      lockHandle,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    if (prepared.ok) {
      transferredOwnership = true;
    }
    return prepared;
  } finally {
    if (!transferredOwnership) {
      lockHandle.release();
    }
  }
}

async function verifyMainRepoReadyForBegin(
  gitClient: GitClient,
  canonicalRepoRoot: string,
  signal?: AbortSignal,
): Promise<Result<{ readonly branch: string; readonly sha: string }, SandboxError>> {
  const headResult = await gitClient.getHeadState(canonicalRepoRoot, signal);
  if (!headResult.ok) {
    return err(mapRepoLookupError(headResult.error));
  }
  if (headResult.value.detached) {
    return err({
      code: "DETACHED_HEAD_UNSUPPORTED",
      message: "Sandbox transactions require an attached branch; detached HEAD is unsupported.",
    });
  }

  const statusResult = await gitClient.getStatus(canonicalRepoRoot, signal);
  if (!statusResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: statusResult.error.message });
  }
  if (statusResult.value.length > 0) {
    return err({
      code: "DIRTY_WORKSPACE",
      message:
        "Main repository working tree is dirty; commit or clean changes before starting a transaction.",
      dirtyPaths: statusResult.value.map((entry) => entry.path),
    });
  }

  return ok({ branch: headResult.value.branch, sha: headResult.value.sha });
}

async function prepareWorktreeUnderLock(params: {
  readonly gitClient: GitClient;
  readonly canonicalRepoRoot: string;
  readonly canonicalManagedRoot: string;
  readonly transactionId: string;
  readonly dependencyContext: ReturnType<typeof resolveWorktreeDependencyContext> extends Result<
    infer T,
    SandboxError
  >
    ? T
    : never;
  readonly lockHandle: NonNullable<ReturnType<RepoWriteLockRegistry["tryAcquire"]>>;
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
    safeRemoveManagedWorktreeDir(params.canonicalManagedRoot, allocated.value.worktreePath);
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

async function inventoryStaleResourcesImpl(
  gitClient: GitClient,
  lockRegistry: RepoWriteLockRegistry,
  managedTempRootOption: string | undefined,
  workspacePath: string,
): Promise<Result<StaleSandboxInventory, SandboxError>> {
  const repoRootResult = await resolveCanonicalRepoRoot(gitClient, workspacePath);
  if (!repoRootResult.ok) {
    return repoRootResult;
  }
  const canonicalRepoRoot = repoRootResult.value;

  const managedRootResult = resolveManagedTempRoot(managedTempRootOption);
  if (!managedRootResult.ok) {
    return managedRootResult;
  }
  const canonicalManagedRoot = managedRootResult.value;

  const worktreesResult = await gitClient.listWorktrees(canonicalRepoRoot);
  if (!worktreesResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: worktreesResult.error.message });
  }

  const branchesResult = await gitClient.listBranches(
    canonicalRepoRoot,
    `${SANDBOX_BRANCH_PREFIX}*`,
  );
  if (!branchesResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: branchesResult.error.message });
  }

  const activeOwner = lockRegistry.getActiveOwner(canonicalRepoRoot);
  const managedWorktrees: StaleWorktreeEntry[] = [];

  for (const record of worktreesResult.value) {
    const insideManaged = isPathInsideManagedTempRoot(canonicalManagedRoot, record.path);
    const hasManagedBranch = record.branch !== null && isManagedSandboxBranch(record.branch);
    if (!insideManaged && !hasManagedBranch) {
      continue;
    }

    const hint = path.basename(record.path);
    const isActive =
      activeOwner !== null &&
      (hint === activeOwner || record.branch === `${SANDBOX_BRANCH_PREFIX}${activeOwner}`);

    managedWorktrees.push({
      branch: record.branch,
      headSha: record.headSha,
      worktreeRelativeHint: hint,
      insideManagedTempRoot: insideManaged,
      isActiveTransaction: isActive,
      prunable: record.prunable,
    });
  }

  return ok({
    managedWorktrees,
    managedBranches: branchesResult.value,
  });
}

export function createSandboxManagerWithGitClient(
  gitClient: GitClient,
  options?: SandboxManagerOptions,
): SandboxManager {
  const lockRegistry = createRepoWriteLockRegistry();
  const managedTempRoot = options?.managedTempRoot;

  return {
    begin: (input) => beginTransactionImpl(gitClient, lockRegistry, managedTempRoot, input),
    inventoryStaleResources: (workspacePath) =>
      inventoryStaleResourcesImpl(gitClient, lockRegistry, managedTempRoot, workspacePath),
  };
}

export function createSandboxManager(options?: SandboxManagerOptions): SandboxManager {
  const gitClient = createGitClient(
    options?.gitTimeoutMs !== undefined ? { timeoutMs: options.gitTimeoutMs } : undefined,
  );
  return createSandboxManagerWithGitClient(gitClient, options);
}
