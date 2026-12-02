import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

export const DEFAULT_MAX_CONCURRENT_OPERATIONS = 8;

export type ConcurrencyGuardErrorCode =
  | "WORKSPACE_BUSY"
  | "MAX_CONCURRENCY_EXCEEDED"
  | "REQUEST_CANCELLED"
  | "SERVER_SHUTTING_DOWN";

export interface ConcurrencyGuardError {
  readonly code: ConcurrencyGuardErrorCode;
  readonly message: string;
}

export interface ExecutionLease {
  readonly signal: AbortSignal;
  release(): void;
}

export interface WorkspaceConcurrencyGuard {
  acquireRead(requestSignal?: AbortSignal): Result<ExecutionLease, ConcurrencyGuardError>;
  acquireWrite(
    workspaceKey: string,
    requestSignal?: AbortSignal,
  ): Result<ExecutionLease, ConcurrencyGuardError>;
  getActiveCounts(): {
    readonly globalActive: number;
    readonly activeWriteWorkspaces: number;
    readonly shuttingDown: boolean;
  };
  beginShutdown(): void;
  waitForDrain(timeoutMs: number): Promise<boolean>;
}

interface GuardState {
  readonly maxGlobal: number;
  readonly shutdownController: AbortController;
  readonly activeWriteWorkspaces: Set<string>;
  readonly drainWaiters: Set<() => void>;
  globalActive: number;
  shuttingDown: boolean;
}

function linkSignals(
  shutdownSignal: AbortSignal,
  requestSignal: AbortSignal | undefined,
): AbortSignal {
  if (requestSignal === undefined) {
    return shutdownSignal;
  }
  return AbortSignal.any([shutdownSignal, requestSignal]);
}

function checkCapacity(
  state: GuardState,
  workspaceKey: string | null,
  requestSignal: AbortSignal | undefined,
): ConcurrencyGuardError | null {
  if (state.shuttingDown) {
    return {
      code: "SERVER_SHUTTING_DOWN",
      message: "MCP server is shutting down and cannot accept new tool requests.",
    };
  }
  if (requestSignal?.aborted === true) {
    return {
      code: "REQUEST_CANCELLED",
      message: "Request was cancelled by the client before execution started.",
    };
  }
  if (workspaceKey !== null && state.activeWriteWorkspaces.has(workspaceKey)) {
    return {
      code: "WORKSPACE_BUSY",
      message: "Another write refactoring transaction is already in progress for this workspace.",
    };
  }
  if (state.globalActive >= state.maxGlobal) {
    return {
      code: "MAX_CONCURRENCY_EXCEEDED",
      message: `Server concurrency limit (${state.maxGlobal}) reached; retry after active operations finish.`,
    };
  }
  return null;
}

function notifyDrainIfIdle(state: GuardState): void {
  if (state.globalActive > 0) {
    return;
  }
  for (const resolve of state.drainWaiters) {
    resolve();
  }
  state.drainWaiters.clear();
}

function createLease(
  state: GuardState,
  workspaceKey: string | null,
  requestSignal: AbortSignal | undefined,
): ExecutionLease {
  state.globalActive += 1;
  if (workspaceKey !== null) {
    state.activeWriteWorkspaces.add(workspaceKey);
  }

  let released = false;
  const signal = linkSignals(state.shutdownController.signal, requestSignal);
  return {
    signal,
    release(): void {
      if (released) {
        return;
      }
      released = true;
      state.globalActive = Math.max(0, state.globalActive - 1);
      if (workspaceKey !== null) {
        state.activeWriteWorkspaces.delete(workspaceKey);
      }
      notifyDrainIfIdle(state);
    },
  };
}

function waitForGuardDrain(state: GuardState, timeoutMs: number): Promise<boolean> {
  if (state.globalActive === 0) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const onDrained = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      state.drainWaiters.delete(onDrained);
      resolve(false);
    }, Math.max(0, timeoutMs));
    timer.unref();
    state.drainWaiters.add(onDrained);
  });
}

export function createWorkspaceConcurrencyGuard(
  maxConcurrentOperations: number = DEFAULT_MAX_CONCURRENT_OPERATIONS,
): WorkspaceConcurrencyGuard {
  const maxGlobal =
    Number.isInteger(maxConcurrentOperations) && maxConcurrentOperations >= 1
      ? maxConcurrentOperations
      : DEFAULT_MAX_CONCURRENT_OPERATIONS;

  const state: GuardState = {
    maxGlobal,
    shutdownController: new AbortController(),
    activeWriteWorkspaces: new Set<string>(),
    drainWaiters: new Set<() => void>(),
    globalActive: 0,
    shuttingDown: false,
  };

  return {
    acquireRead(requestSignal?: AbortSignal): Result<ExecutionLease, ConcurrencyGuardError> {
      const failure = checkCapacity(state, null, requestSignal);
      return failure !== null ? err(failure) : ok(createLease(state, null, requestSignal));
    },

    acquireWrite(
      workspaceKey: string,
      requestSignal?: AbortSignal,
    ): Result<ExecutionLease, ConcurrencyGuardError> {
      const failure = checkCapacity(state, workspaceKey, requestSignal);
      return failure !== null ? err(failure) : ok(createLease(state, workspaceKey, requestSignal));
    },

    getActiveCounts() {
      return {
        globalActive: state.globalActive,
        activeWriteWorkspaces: state.activeWriteWorkspaces.size,
        shuttingDown: state.shuttingDown,
      };
    },

    beginShutdown(): void {
      if (state.shuttingDown) {
        return;
      }
      state.shuttingDown = true;
      state.shutdownController.abort(new Error("MCP server shutting down."));
    },

    waitForDrain(timeoutMs: number): Promise<boolean> {
      return waitForGuardDrain(state, timeoutMs);
    },
  };
}
