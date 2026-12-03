import type { GitClient } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type {
  RepoWriteLockPort,
  RevertCommittedShaInput,
  RevertCommittedShaResult,
  SandboxError,
} from "./domain/transactionTypes.js";
import { generateTransactionId } from "./managedTempRoot.js";
import { resolveCanonicalRepoRoot, verifyMainRepoReadyForBegin } from "./repoPreflight.js";
import { safeReleaseLock } from "./repoWriteLock.js";

async function checkAndExecuteRevert(
  gitClient: GitClient,
  canonicalRepoRoot: string,
  input: RevertCommittedShaInput,
  dryRun: boolean,
): Promise<Result<RevertCommittedShaResult, SandboxError>> {
  const readyResult = await verifyMainRepoReadyForBegin(gitClient, canonicalRepoRoot, input.signal);
  if (!readyResult.ok) {
    return readyResult;
  }

  const ancestorResult = await gitClient.isAncestor(
    canonicalRepoRoot,
    input.commitSha,
    "HEAD",
    input.signal,
  );
  if (!ancestorResult.ok) {
    return err({ code: "GIT_OPERATION_FAILED", message: ancestorResult.error.message });
  }
  if (!ancestorResult.value) {
    return err({
      code: "COMMIT_NOT_IN_HISTORY",
      message: `Commit '${input.commitSha}' is not in the current branch '${readyResult.value.branch}' history.`,
    });
  }

  if (dryRun) {
    return ok({
      dryRun: true,
      baseBranch: readyResult.value.branch,
      baseSha: readyResult.value.sha,
      targetCommitSha: input.commitSha,
      revertCommitSha: null,
    });
  }

  const revertResult = await gitClient.revertCommit({
    cwd: canonicalRepoRoot,
    commitSha: input.commitSha,
    ...(input.authorName !== undefined ? { authorName: input.authorName } : {}),
    ...(input.authorEmail !== undefined ? { authorEmail: input.authorEmail } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!revertResult.ok) {
    if (revertResult.error.code === "REVERT_CONFLICT") {
      return err({ code: "REVERT_CONFLICT", message: revertResult.error.message });
    }
    return err({ code: "GIT_OPERATION_FAILED", message: revertResult.error.message });
  }

  return ok({
    dryRun: false,
    baseBranch: readyResult.value.branch,
    baseSha: readyResult.value.sha,
    targetCommitSha: input.commitSha,
    revertCommitSha: revertResult.value.sha,
  });
}

export async function revertCommittedShaImpl(
  gitClient: GitClient,
  lockPort: RepoWriteLockPort,
  input: RevertCommittedShaInput,
): Promise<Result<RevertCommittedShaResult, SandboxError>> {
  const dryRun = input.dryRun !== false;
  const repoRootResult = await resolveCanonicalRepoRoot(gitClient, input.workspacePath, input.signal);
  if (!repoRootResult.ok) {
    return repoRootResult;
  }
  const canonicalRepoRoot = repoRootResult.value;

  if (dryRun) {
    return checkAndExecuteRevert(gitClient, canonicalRepoRoot, input, true);
  }

  const lockHandle = lockPort.tryAcquire(canonicalRepoRoot, `revert_${generateTransactionId()}`);
  if (lockHandle === null) {
    return err({
      code: "REPO_WRITE_LOCKED",
      message: "Another sandbox write transaction is currently active for this repository.",
    });
  }
  try {
    return await checkAndExecuteRevert(gitClient, canonicalRepoRoot, input, false);
  } finally {
    await safeReleaseLock(lockHandle);
  }
}
