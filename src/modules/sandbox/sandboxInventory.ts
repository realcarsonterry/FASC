import path from "node:path";
import type { GitClient } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type {
  RepoWriteLockPort,
  SandboxError,
  StaleSandboxInventory,
  StaleWorktreeEntry,
} from "./domain/transactionTypes.js";
import {
  SANDBOX_BRANCH_PREFIX,
  isManagedSandboxBranch,
  isPathInsideManagedTempRoot,
  resolveManagedTempRoot,
} from "./managedTempRoot.js";
import { resolveCanonicalRepoIdentity } from "./repoPreflight.js";
import { inspectRepoWriteLock } from "./repoWriteLock.js";

export async function inventoryStaleResourcesImpl(
  gitClient: GitClient,
  lockPort: RepoWriteLockPort,
  managedTempRootOption: string | undefined,
  workspacePath: string,
): Promise<Result<StaleSandboxInventory, SandboxError>> {
  const repoIdentityResult = await resolveCanonicalRepoIdentity(gitClient, workspacePath);
  if (!repoIdentityResult.ok) {
    return repoIdentityResult;
  }
  const canonicalRepoRoot = repoIdentityResult.value.topLevelDir;
  const canonicalLockIdentity = repoIdentityResult.value.gitCommonDir;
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

  const lockStatusResult = inspectRepoWriteLock(lockPort, canonicalLockIdentity);
  if (!lockStatusResult.ok) {
    return lockStatusResult;
  }
  const lockStatus = lockStatusResult.value;
  const activeOwner = lockStatus.status === "active" ? (lockStatus.ownerId ?? null) : null;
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
    lockStatus,
  });
}
