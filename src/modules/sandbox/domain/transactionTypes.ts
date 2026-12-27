import type {
  DependencyLookupSource,
  ProjectEcosystemKind,
  WorktreeDependencyCapabilities,
} from "../../../languages/contracts/public.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export type SandboxTransactionStatus =
  | "created"
  | "prepared"
  | "executing"
  | "verified"
  | "committing"
  | "committed"
  | "committed_with_cleanup_pending"
  | "merge_conflict"
  | "rolling_back"
  | "rolled_back"
  | "failed";

export interface ManualRecoveryInfo {
  readonly tempBranch: string;
  readonly worktreeRelativeHint: string;
  readonly suggestedCommands: readonly string[];
}

export interface TransactionIdentity {
  readonly transactionId: string;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly tempBranch: string;
}

export type SandboxTransactionState =
  | (TransactionIdentity & {
      readonly status: "created";
    })
  | (TransactionIdentity & {
      readonly status: "prepared";
      readonly worktreeHint: string;
    })
  | (TransactionIdentity & {
      readonly status: "executing";
      readonly worktreeHint: string;
    })
  | (TransactionIdentity & {
      readonly status: "verified";
      readonly worktreeHint: string;
    })
  | (TransactionIdentity & {
      readonly status: "committing";
      readonly worktreeHint: string;
    })
  | (TransactionIdentity & {
      readonly status: "committed";
      readonly mergedCommitSha: string;
    })
  | (TransactionIdentity & {
      readonly status: "committed_with_cleanup_pending";
      readonly mergedCommitSha: string;
      readonly cleanupErrors: readonly string[];
      readonly manualRecovery: ManualRecoveryInfo;
    })
  | (TransactionIdentity & {
      readonly status: "merge_conflict";
      readonly worktreeHint: string;
      readonly observedBranch: string | null;
      readonly observedHeadSha: string;
      readonly reason: string;
    })
  | (TransactionIdentity & {
      readonly status: "rolling_back";
      readonly fromStatus: SandboxTransactionStatus;
    })
  | (TransactionIdentity & {
      readonly status: "rolled_back";
      readonly cleanupWarnings: readonly string[];
    })
  | (TransactionIdentity & {
      readonly status: "failed";
      readonly fromStatus: SandboxTransactionStatus;
      readonly reason: string;
      readonly manualRecovery?: ManualRecoveryInfo;
    });

export interface ExecutionAuthorization {
  readonly grantedBy: string;
  readonly scope: "worktree_dependency_install";
  readonly allowOfflineInstallOnly: boolean;
}

export type SupportedPackageManager = "npm" | "pnpm" | "yarn";

export type WorktreeDependencyStrategy =
  | {
      readonly kind: "none";
      readonly ecosystem?: ProjectEcosystemKind;
      readonly projectRootPath?: ProjectRootPath;
    }
  | {
      readonly kind: "node-path-readonly";
      readonly includeTypeRoots?: boolean;
      readonly ecosystem?: ProjectEcosystemKind;
      readonly projectRootPath?: ProjectRootPath;
    }
  | {
      readonly kind: "explicit-install";
      readonly authorization?: ExecutionAuthorization;
      readonly packageManager: SupportedPackageManager;
      readonly ecosystem?: ProjectEcosystemKind;
      readonly projectRootPath?: ProjectRootPath;
    };

export interface DependencyInstallCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwdRelative?: ProjectRootPath;
}

export interface WorktreeDependencyContext {
  readonly strategyKind: WorktreeDependencyStrategy["kind"];
  readonly ecosystem?: ProjectEcosystemKind;
  readonly projectRootPath?: ProjectRootPath;
  readonly envOverrides: Readonly<Record<string, string>>;
  readonly tsTypeRoots: readonly string[];
  readonly readonlyDependencyLookupRoots: readonly string[];
  readonly installCommand: DependencyInstallCommand | null;
  readonly capabilities?: WorktreeDependencyCapabilities;
  readonly lookupSources?: readonly DependencyLookupSource[];
  readonly limitations: readonly string[];
}

export interface DirtyWorkspaceError {
  readonly code: "DIRTY_WORKSPACE";
  readonly message: string;
  readonly dirtyPaths: readonly string[];
}

export interface DirtySubmoduleError {
  readonly code: "DIRTY_SUBMODULE";
  readonly message: string;
  readonly submodulePaths: readonly string[];
}

export type NonDirtySandboxErrorCode =
  | "INVALID_WORKSPACE"
  | "NOT_A_GIT_REPOSITORY"
  | "REVISION_MISMATCH"
  | "DETACHED_HEAD_UNSUPPORTED"
  | "REPO_WRITE_LOCKED"
  | "LOCK_COORDINATION_UNAVAILABLE"
  | "EXECUTION_AUTHORIZATION_REQUIRED"
  | "DEPENDENCY_RESOLUTION_UNAVAILABLE"
  | "VERIFIED_CANDIDATE_MISMATCH"
  | "INVALID_STAGED_PATHS"
  | "NOTHING_TO_COMMIT"
  | "INVALID_TRANSACTION_STATE"
  | "MANAGED_TEMP_BOUNDARY_VIOLATION"
  | "COMMIT_NOT_IN_HISTORY"
  | "REVERT_CONFLICT"
  | "GIT_OPERATION_FAILED";

export type SandboxErrorCode = "DIRTY_WORKSPACE" | "DIRTY_SUBMODULE" | NonDirtySandboxErrorCode;

export type SandboxError =
  | DirtyWorkspaceError
  | DirtySubmoduleError
  | {
      readonly code: NonDirtySandboxErrorCode;
      readonly message: string;
      readonly recovery?: ManualRecoveryInfo;
    };

export interface BeginTransactionInput {
  readonly expectedBase?: { readonly sha: string; readonly branch?: string | null };
  readonly workspacePath: string;
  readonly dependencyStrategy?: WorktreeDependencyStrategy;
  readonly ecosystem?: ProjectEcosystemKind;
  readonly projectRootPath?: ProjectRootPath;
  readonly signal?: AbortSignal;
}

export interface CommitTransactionInput {
  readonly measuredFiles?: readonly {
    readonly path: WorkspacePath;
    readonly beforeFingerprint: string | null;
    readonly afterFingerprint: string | null;
  }[];
  readonly stagedPaths: readonly WorkspacePath[];
  readonly commitMessage: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly signal?: AbortSignal;
}

export type CommitOutcome =
  | {
      readonly kind: "committed";
      readonly state: Extract<SandboxTransactionState, { readonly status: "committed" }>;
    }
  | {
      readonly kind: "committed_with_cleanup_pending";
      readonly state: Extract<
        SandboxTransactionState,
        { readonly status: "committed_with_cleanup_pending" }
      >;
    }
  | {
      readonly kind: "merge_conflict";
      readonly state: Extract<SandboxTransactionState, { readonly status: "merge_conflict" }>;
    };

export type RepoWriteLockStatus = "unlocked" | "active" | "stale_dead_pid" | "unknown_owner";

export interface RepoWriteLockInspection {
  readonly status: RepoWriteLockStatus;
  readonly ownerId?: string;
  readonly pid?: number;
  readonly lockToken?: string;
  readonly startedAt?: string;
  readonly heartbeatAt?: string;
  readonly detail?: string;
}

export interface RepoWriteLockHandle {
  readonly lockKey: string;
  readonly ownerId: string;
  readonly lockToken?: string;
  release(): Promise<void> | void;
}

export interface RepoWriteLockPort {
  tryAcquire(canonicalRepoRoot: string, ownerId: string): RepoWriteLockHandle | null;
  inspect(canonicalRepoRoot: string): RepoWriteLockInspection;
  forceReleaseStale(canonicalRepoRoot: string): Promise<boolean>;
}

export interface StaleWorktreeEntry {
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly worktreeRelativeHint: string;
  readonly insideManagedTempRoot: boolean;
  readonly isActiveTransaction: boolean;
  readonly prunable: boolean;
}

export interface StaleSandboxInventory {
  readonly managedWorktrees: readonly StaleWorktreeEntry[];
  readonly managedBranches: readonly string[];
  readonly lockStatus: RepoWriteLockInspection;
}

export interface RecoverSandboxInput {
  readonly workspacePath: string;
  readonly dryRun?: boolean;
  readonly signal?: AbortSignal;
}

export interface SandboxRecoveryReport {
  readonly dryRun: boolean;
  readonly lockStatusBefore: RepoWriteLockInspection;
  readonly plannedWorktrees: readonly string[];
  readonly plannedBranches: readonly string[];
  readonly plannedStaleLockRelease: boolean;
  readonly removedWorktrees: readonly string[];
  readonly deletedBranches: readonly string[];
  readonly staleLockReleased: boolean;
  readonly prunedWorktrees: boolean;
  readonly skippedUnmanagedCount: number;
  readonly warnings: readonly string[];
  readonly suggestedManualCommands: readonly string[];
}

export interface RevertCommittedShaInput {
  readonly workspacePath: string;
  readonly commitSha: string;
  readonly dryRun?: boolean;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly signal?: AbortSignal;
}

export interface RevertCommittedShaResult {
  readonly dryRun: boolean;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly targetCommitSha: string;
  readonly revertCommitSha: string | null;
}

export interface SandboxManagerOptions {
  readonly managedTempRoot?: string;
  readonly gitTimeoutMs?: number;
  readonly gitCleanupTimeoutMs?: number;
  readonly repoWriteLock?: RepoWriteLockPort;
}
