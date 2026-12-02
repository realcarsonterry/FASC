import type {
  SandboxTransactionState,
  SandboxTransactionStatus,
  TransactionIdentity,
} from "./transactionTypes.js";

export const ALLOWED_TRANSACTION_TRANSITIONS: Readonly<
  Record<SandboxTransactionStatus, readonly SandboxTransactionStatus[]>
> = {
  created: ["prepared", "rolling_back", "failed"],
  prepared: ["executing", "rolling_back", "failed"],
  executing: ["verified", "rolling_back", "failed"],
  verified: ["committing", "rolling_back", "failed"],
  committing: [
    "committed",
    "committed_with_cleanup_pending",
    "merge_conflict",
    "rolling_back",
    "failed",
  ],
  merge_conflict: ["rolling_back", "failed"],
  rolling_back: ["rolled_back", "failed"],
  committed: [],
  committed_with_cleanup_pending: [],
  rolled_back: [],
  failed: [],
};

export const TERMINAL_TRANSACTION_STATUSES: ReadonlySet<SandboxTransactionStatus> = new Set([
  "committed",
  "committed_with_cleanup_pending",
  "rolled_back",
  "failed",
]);

export class InvalidTransitionError extends Error {
  readonly code = "INVALID_TRANSACTION_TRANSITION" as const;
  readonly transactionId: string;
  readonly from: SandboxTransactionStatus;
  readonly to: SandboxTransactionStatus;

  constructor(
    transactionId: string,
    from: SandboxTransactionStatus,
    to: SandboxTransactionStatus,
    detail?: string,
  ) {
    const suffix = detail !== undefined ? ` (${detail})` : "";
    super(`Invalid sandbox transaction transition from '${from}' to '${to}'${suffix}.`);
    this.name = "InvalidTransitionError";
    this.transactionId = transactionId;
    this.from = from;
    this.to = to;
  }
}

export function canTransitionTransactionState(
  from: SandboxTransactionStatus,
  to: SandboxTransactionStatus,
): boolean {
  return ALLOWED_TRANSACTION_TRANSITIONS[from].includes(to);
}

export function isTerminalTransactionStatus(status: SandboxTransactionStatus): boolean {
  return TERMINAL_TRANSACTION_STATUSES.has(status);
}

export function transitionTransactionState<TNext extends SandboxTransactionState>(
  current: SandboxTransactionState,
  next: TNext,
): TNext {
  if (current.transactionId !== next.transactionId) {
    throw new InvalidTransitionError(
      current.transactionId,
      current.status,
      next.status,
      "transaction identity mismatch",
    );
  }
  if (!canTransitionTransactionState(current.status, next.status)) {
    throw new InvalidTransitionError(current.transactionId, current.status, next.status);
  }
  return next;
}

export interface TransactionStateMachine {
  getState(): SandboxTransactionState;
  canTransitionTo(target: SandboxTransactionStatus): boolean;
  transition<TNext extends SandboxTransactionState>(next: TNext): TNext;
}

export function createInitialTransactionState(
  identity: TransactionIdentity,
): Extract<SandboxTransactionState, { readonly status: "created" }> {
  return {
    status: "created",
    transactionId: identity.transactionId,
    baseBranch: identity.baseBranch,
    baseSha: identity.baseSha,
    tempBranch: identity.tempBranch,
  };
}

export function createTransactionStateMachine(
  initialState: SandboxTransactionState,
): TransactionStateMachine {
  let state: SandboxTransactionState = initialState;

  return {
    getState(): SandboxTransactionState {
      return state;
    },
    canTransitionTo(target: SandboxTransactionStatus): boolean {
      return canTransitionTransactionState(state.status, target);
    },
    transition<TNext extends SandboxTransactionState>(next: TNext): TNext {
      state = transitionTransactionState(state, next);
      return next;
    },
  };
}
