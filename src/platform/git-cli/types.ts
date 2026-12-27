import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

export type GitErrorCode =
  | "GIT_UNAVAILABLE"
  | "NOT_A_GIT_REPOSITORY"
  | "INVALID_GIT_ARGUMENT"
  | "NOTHING_TO_COMMIT"
  | "FF_MERGE_FAILED"
  | "REVERT_CONFLICT"
  | "GIT_TIMED_OUT"
  | "GIT_ABORTED"
  | "GIT_COMMAND_FAILED";

export interface GitCliError {
  readonly code: GitErrorCode;
  readonly message: string;
  readonly exitCode?: number | null;
}

export interface GitRepoRootInfo {
  readonly topLevelDir: string;
  readonly gitCommonDir: string;
}

export interface GitStatusEntry {
  readonly indexStatus: string;
  readonly workTreeStatus: string;
  readonly path: string;
  readonly originalPath?: string;
  readonly untracked: boolean;
}

export type GitHeadState =
  | {
      readonly detached: false;
      readonly branch: string;
      readonly sha: string;
    }
  | {
      readonly detached: true;
      readonly sha: string;
    };

export interface GitWorktreeRecord {
  readonly path: string;
  readonly headSha: string | null;
  readonly branch: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
  readonly prunable: boolean;
}

export type GitSubmoduleState = "clean" | "modified" | "uninitialized" | "conflict";

export interface GitSubmoduleRecord {
  readonly path: string;
  readonly state: GitSubmoduleState;
}

export interface GitAddWorktreeParams {
  readonly cwd: string;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly startPoint: string;
  readonly signal?: AbortSignal;
}

export interface GitRemoveWorktreeParams {
  readonly cwd: string;
  readonly worktreePath: string;
  readonly force?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface GitStagePathsParams {
  readonly cwd: string;
  readonly relativePaths: readonly string[];
  readonly signal?: AbortSignal;
}

export interface GitCommitParams {
  readonly cwd: string;
  readonly message: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly signal?: AbortSignal;
}

export interface GitCommitResult {
  readonly sha: string;
  readonly signed: false;
}

export interface GitMergeFastForwardParams {
  readonly cwd: string;
  readonly sourceBranch: string;
  readonly signal?: AbortSignal;
}

export interface GitDeleteBranchParams {
  readonly cwd: string;
  readonly branchName: string;
  readonly force?: boolean;
  readonly signal?: AbortSignal;
}

export interface GitRevertCommitParams {
  readonly cwd: string;
  readonly commitSha: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly signal?: AbortSignal;
}

export interface GitRevertCommitResult {
  readonly sha: string;
  readonly signed: false;
}

export type GitEvolutionDegradedReason =
  | "GIT_UNAVAILABLE"
  | "NOT_A_GIT_REPOSITORY"
  | "SHALLOW_REPOSITORY"
  | "NO_COMMIT_HISTORY"
  | "GIT_HISTORY_UNAVAILABLE";

export interface GitCommitFileChange {
  readonly commitSha: string;
  readonly committedAtIso: string;
  readonly file: WorkspacePath;
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly isBinary: boolean;
}

export interface GitCommitHistoryOptions {
  readonly sinceDays?: number;
  readonly maxCommits?: number;
  readonly maxFilesPerCommit?: number;
  readonly now?: Date;
  readonly signal?: AbortSignal;
}

export interface GitCommitHistorySummary {
  readonly available: boolean;
  readonly degradedReason: GitEvolutionDegradedReason | null;
  readonly degradedDetail?: string;
  readonly windowDays: number;
  readonly maxCommits: number;
  readonly maxFilesPerCommit: number;
  readonly scannedCommitCount: number;
  readonly skippedBulkCommitCount: number;
  readonly truncated: boolean;
  readonly changes: readonly GitCommitFileChange[];
}

export interface GitClientOptions {
  readonly timeoutMs?: number;
  readonly cleanupTimeoutMs?: number;
  readonly maxOutputBytes?: number;
}

export interface ResolvedGitClientOptions {
  readonly timeoutMs: number;
  readonly cleanupTimeoutMs: number;
  readonly maxOutputBytes: number;
}

export interface GitTreeChange {
  readonly path: string;
  readonly beforeMode: string;
  readonly afterMode: string;
  readonly before: string;
  readonly after: string;
}

export interface GitClient {
  readStagedDelta(cwd: string, base: string, signal?: AbortSignal):
    Promise<Result<{ tree: string; changes: readonly GitTreeChange[] }, GitCliError>>;
  readBlobText(cwd: string, id: string, signal?: AbortSignal): Promise<Result<string, GitCliError>>;
  readCommitIdentity(cwd: string, id: string, signal?: AbortSignal):
    Promise<Result<{ tree: string; parent: string }, GitCliError>>;
  resolveRepoRoot(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<Result<GitRepoRootInfo, GitCliError>>;
  getStatus(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<Result<readonly GitStatusEntry[], GitCliError>>;
  getHeadState(cwd: string, signal?: AbortSignal): Promise<Result<GitHeadState, GitCliError>>;
  listWorktrees(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<Result<readonly GitWorktreeRecord[], GitCliError>>;
  listBranches(
    cwd: string,
    pattern: string,
    signal?: AbortSignal,
  ): Promise<Result<readonly string[], GitCliError>>;
  listSubmodules(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<Result<readonly GitSubmoduleRecord[], GitCliError>>;
  isAncestor(
    cwd: string,
    commitSha: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<Result<boolean, GitCliError>>;
  addWorktree(params: GitAddWorktreeParams): Promise<Result<void, GitCliError>>;
  removeWorktree(params: GitRemoveWorktreeParams): Promise<Result<void, GitCliError>>;
  pruneWorktrees(cwd: string, signal?: AbortSignal): Promise<Result<void, GitCliError>>;
  stagePaths(params: GitStagePathsParams): Promise<Result<void, GitCliError>>;
  commit(params: GitCommitParams): Promise<Result<GitCommitResult, GitCliError>>;
  mergeFastForwardOnly(
    params: GitMergeFastForwardParams,
  ): Promise<Result<{ readonly headSha: string }, GitCliError>>;
  deleteBranch(params: GitDeleteBranchParams): Promise<Result<void, GitCliError>>;
  revertCommit(params: GitRevertCommitParams): Promise<Result<GitRevertCommitResult, GitCliError>>;
  readCommitHistorySummary(
    repoRoot: string,
    options?: GitCommitHistoryOptions,
  ): Promise<GitCommitHistorySummary>;
}
