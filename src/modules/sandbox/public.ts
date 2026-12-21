export {
  EXPLICIT_INSTALL_LIMITATIONS,
  NODE_PATH_READONLY_LIMITATIONS,
  NONE_STRATEGY_LIMITATIONS,
  SANDBOX_SECURITY_BOUNDARY_NOTE,
  validateDependencyStrategy,
} from "./domain/dependencyStrategy.js";
export type { ValidatedDependencyPlan } from "./domain/dependencyStrategy.js";
export {
  ALLOWED_TRANSACTION_TRANSITIONS,
  InvalidTransitionError,
  TERMINAL_TRANSACTION_STATUSES,
  canTransitionTransactionState,
  createInitialTransactionState,
  createTransactionStateMachine,
  isTerminalTransactionStatus,
  transitionTransactionState,
} from "./domain/transactionStateMachine.js";
export type { TransactionStateMachine } from "./domain/transactionStateMachine.js";
export type {
  BeginTransactionInput,
  CommitOutcome,
  CommitTransactionInput,
  DependencyInstallCommand,
  DirtySubmoduleError,
  DirtyWorkspaceError,
  ExecutionAuthorization,
  ManualRecoveryInfo,
  NonDirtySandboxErrorCode,
  RecoverSandboxInput,
  RepoWriteLockHandle,
  RepoWriteLockInspection,
  RepoWriteLockPort,
  RepoWriteLockStatus,
  RevertCommittedShaInput,
  RevertCommittedShaResult,
  SandboxError,
  SandboxErrorCode,
  SandboxManagerOptions,
  SandboxRecoveryReport,
  SandboxTransactionState,
  SandboxTransactionStatus,
  StaleSandboxInventory,
  StaleWorktreeEntry,
  SupportedPackageManager,
  TransactionIdentity,
  WorktreeDependencyContext,
  WorktreeDependencyStrategy,
} from "./domain/transactionTypes.js";
export { createInMemoryRepoWriteLock } from "./repoWriteLock.js";
export { createSandboxManager } from "./sandboxManager.js";
export type { SandboxManager } from "./sandboxManager.js";
export type { SandboxTransaction } from "./sandboxTransaction.js";
export { resolveWorktreeDependencyContext } from "./worktreeDependencyResolver.js";
