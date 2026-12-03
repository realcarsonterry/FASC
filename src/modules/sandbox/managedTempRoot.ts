import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { retryFsAsync } from "../../platform/fs/retryFs.js";
import type { GitClient, GitCliError, GitRemoveWorktreeParams } from "../../platform/git-cli/types.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type {
  ManualRecoveryInfo,
  SandboxError,
  TransactionIdentity,
} from "./domain/transactionTypes.js";

export const SANDBOX_BRANCH_PREFIX = "refact-mcp/tx/";
export const MANAGED_WORKTREE_DIR_PREFIX = "t_";
const DEFAULT_MANAGED_TEMP_SUBDIR = "rmcp";

const TRANSIENT_GIT_CLEANUP_PATTERNS: readonly RegExp[] = [
  /\bEBUSY\b/i,
  /\bEPERM\b/i,
  /\bENOTEMPTY\b/i,
  /\bEMFILE\b/i,
  /permission denied/i,
  /device or resource busy/i,
  /directory not empty/i,
  /unlink of file/i,
  /cannot remove/i,
  /failed to delete/i,
];

function realPathOrAncestor(targetPath: string): string {
  const missing: string[] = [];
  let current = path.resolve(targetPath);

  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return current;
    }
    missing.push(path.basename(current));
    current = parent;
  }

  const realAncestor = fs.realpathSync.native(current);
  return missing.length === 0 ? realAncestor : path.join(realAncestor, ...missing.reverse());
}

function isStrictDescendantPath(parentCanonical: string, candidatePath: string): boolean {
  const normalizedParent = path.resolve(parentCanonical);
  const normalizedCandidate = path.resolve(candidatePath);

  const relativeDirect = path.relative(normalizedParent, normalizedCandidate);
  if (
    relativeDirect === "" ||
    relativeDirect === "." ||
    relativeDirect === ".." ||
    relativeDirect.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeDirect)
  ) {
    return false;
  }

  if (process.platform === "win32") {
    const relativeLower = path.relative(
      normalizedParent.toLowerCase(),
      normalizedCandidate.toLowerCase(),
    );
    if (
      relativeLower === "" ||
      relativeLower === "." ||
      relativeLower === ".." ||
      relativeLower.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativeLower)
    ) {
      return false;
    }
  }

  return true;
}

export function resolveManagedTempRoot(customRoot?: string): Result<string, SandboxError> {
  const targetRoot =
    customRoot !== undefined && customRoot.trim().length > 0
      ? path.resolve(customRoot)
      : path.join(os.tmpdir(), DEFAULT_MANAGED_TEMP_SUBDIR);

  try {
    fs.mkdirSync(targetRoot, { recursive: true });
    const canonical = fs.realpathSync.native(targetRoot);
    return ok(canonical);
  } catch {
    return err({
      code: "MANAGED_TEMP_BOUNDARY_VIOLATION",
      message: "Failed to initialize managed temporary root directory for sandbox worktrees.",
    });
  }
}

export function generateTransactionId(): string {
  const timestampPart = Date.now().toString(36);
  const randomPart = crypto.randomBytes(4).toString("hex");
  return `${MANAGED_WORKTREE_DIR_PREFIX}${timestampPart}_${randomPart}`;
}

export function createTransactionIdentity(
  transactionId: string,
  baseBranch: string,
  baseSha: string,
): TransactionIdentity {
  return {
    transactionId,
    baseBranch,
    baseSha,
    tempBranch: `${SANDBOX_BRANCH_PREFIX}${transactionId}`,
  };
}

export function isManagedSandboxBranch(branchName: string): boolean {
  return (
    branchName.startsWith(SANDBOX_BRANCH_PREFIX) &&
    branchName.length > SANDBOX_BRANCH_PREFIX.length
  );
}

export function isPathInsideManagedTempRoot(
  canonicalManagedRoot: string,
  candidatePath: string,
): boolean {
  if (!isStrictDescendantPath(canonicalManagedRoot, candidatePath)) {
    return false;
  }

  const baseName = path.basename(path.resolve(candidatePath));
  if (!baseName.startsWith(MANAGED_WORKTREE_DIR_PREFIX)) {
    return false;
  }

  try {
    const resolvedReal = realPathOrAncestor(candidatePath);
    return isStrictDescendantPath(canonicalManagedRoot, resolvedReal);
  } catch {
    return false;
  }
}

export function allocateManagedWorktreePath(
  canonicalManagedRoot: string,
  transactionId: string,
): Result<{ readonly worktreePath: string; readonly worktreeHint: string }, SandboxError> {
  if (
    !transactionId.startsWith(MANAGED_WORKTREE_DIR_PREFIX) ||
    transactionId.includes("/") ||
    transactionId.includes("\\")
  ) {
    return err({
      code: "MANAGED_TEMP_BOUNDARY_VIOLATION",
      message: "Invalid transaction identifier for managed worktree directory.",
    });
  }
  const worktreePath = path.join(canonicalManagedRoot, transactionId);
  if (!isPathInsideManagedTempRoot(canonicalManagedRoot, worktreePath)) {
    return err({
      code: "MANAGED_TEMP_BOUNDARY_VIOLATION",
      message: "Allocated worktree path escaped managed temporary root.",
    });
  }
  return ok({ worktreePath, worktreeHint: transactionId });
}

export async function safeRemoveManagedWorktreeDir(
  canonicalManagedRoot: string,
  candidatePath: string,
  signal?: AbortSignal,
): Promise<Result<void, SandboxError>> {
  if (!isPathInsideManagedTempRoot(canonicalManagedRoot, candidatePath)) {
    return err({
      code: "MANAGED_TEMP_BOUNDARY_VIOLATION",
      message: "Refused to remove directory outside the managed sandbox temporary root.",
    });
  }
  if (!fs.existsSync(candidatePath)) {
    return ok(undefined);
  }
  try {
    await retryFsAsync(
      () => fs.promises.rm(candidatePath, { recursive: true, force: true }),
      signal !== undefined ? { signal } : undefined,
    );
    return ok(undefined);
  } catch {
    return err({
      code: "GIT_OPERATION_FAILED",
      message: "Failed to remove residual sandbox worktree directory.",
    });
  }
}

class TransientGitCleanupError extends Error {
  readonly gitError: GitCliError;
  constructor(gitError: GitCliError) {
    super(gitError.message);
    this.gitError = gitError;
  }
}

function isTransientGitRemoveError(gitError: GitCliError): boolean {
  if (gitError.code !== "GIT_COMMAND_FAILED") {
    return false;
  }
  return TRANSIENT_GIT_CLEANUP_PATTERNS.some((pattern) => pattern.test(gitError.message));
}

export async function removeWorktreeWithRetry(
  gitClient: GitClient,
  params: GitRemoveWorktreeParams,
): Promise<Result<void, GitCliError>> {
  try {
    return await retryFsAsync(
      async () => {
        const result = await gitClient.removeWorktree(params);
        if (!result.ok && isTransientGitRemoveError(result.error)) {
          throw new TransientGitCleanupError(result.error);
        }
        return result;
      },
      {
        ...(params.signal !== undefined ? { signal: params.signal } : {}),
        shouldRetry: (error) => error instanceof TransientGitCleanupError,
      },
    );
  } catch (error: unknown) {
    if (error instanceof TransientGitCleanupError) {
      return err(error.gitError);
    }
    const detail = error instanceof Error ? error.message : "Worktree removal failed.";
    return err({ code: "GIT_COMMAND_FAILED", message: detail });
  }
}

export function buildManualRecoveryInfo(
  tempBranch: string,
  worktreeHint: string,
  alreadyMerged: boolean,
): ManualRecoveryInfo {
  const deleteBranchCmd = alreadyMerged
    ? `git branch -d ${tempBranch}`
    : `git branch -D ${tempBranch}`;
  return {
    tempBranch,
    worktreeRelativeHint: worktreeHint,
    suggestedCommands: [
      "git worktree list",
      "git worktree remove --force <worktree-path>",
      deleteBranchCmd,
    ],
  };
}
