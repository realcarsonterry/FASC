import { describe, expect, it } from "vitest";
import { validateDependencyStrategy } from "../../../src/modules/sandbox/domain/dependencyStrategy.js";
import {
  ALLOWED_TRANSACTION_TRANSITIONS,
  InvalidTransitionError,
  canTransitionTransactionState,
  createInitialTransactionState,
  createTransactionStateMachine,
  isTerminalTransactionStatus,
  transitionTransactionState,
} from "../../../src/modules/sandbox/domain/transactionStateMachine.js";
import type {
  SandboxTransactionState,
  SandboxTransactionStatus,
  TransactionIdentity,
} from "../../../src/modules/sandbox/domain/transactionTypes.js";

const IDENTITY: TransactionIdentity = {
  transactionId: "tx_test_0001",
  baseBranch: "main",
  baseSha: "0123456789abcdef0123456789abcdef01234567",
  tempBranch: "refact-mcp/tx/tx_test_0001",
};

const ALL_STATUSES: readonly SandboxTransactionStatus[] = [
  "created",
  "prepared",
  "executing",
  "verified",
  "committing",
  "committed",
  "committed_with_cleanup_pending",
  "merge_conflict",
  "rolling_back",
  "rolled_back",
  "failed",
];

function makeState(
  status: SandboxTransactionStatus,
  identity: TransactionIdentity = IDENTITY,
): SandboxTransactionState {
  switch (status) {
    case "created":
      return { ...identity, status };
    case "prepared":
    case "executing":
    case "verified":
    case "committing":
      return { ...identity, status, worktreeHint: "tx_test_0001" };
    case "committed":
      return { ...identity, status, mergedCommitSha: "fedcba9876543210fedcba9876543210fedcba98" };
    case "committed_with_cleanup_pending":
      return {
        ...identity,
        status,
        mergedCommitSha: "fedcba9876543210fedcba9876543210fedcba98",
        cleanupErrors: ["worktree remove failed"],
        manualRecovery: {
          tempBranch: identity.tempBranch,
          worktreeRelativeHint: "tx_test_0001",
          suggestedCommands: [
            "git worktree remove --force <worktree-path>",
            `git branch -d ${identity.tempBranch}`,
          ],
        },
      };
    case "merge_conflict":
      return {
        ...identity,
        status,
        worktreeHint: "tx_test_0001",
        observedBranch: "main",
        observedHeadSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        reason: "Main branch HEAD advanced during transaction.",
      };
    case "rolling_back":
      return { ...identity, status, fromStatus: "prepared" };
    case "rolled_back":
      return { ...identity, status, cleanupWarnings: [] };
    case "failed":
      return { ...identity, status, fromStatus: "created", reason: "Simulated failure" };
  }
}

describe("sandbox/domain transactionStateMachine", () => {
  it("supports the full happy path from created to committed", () => {
    const machine = createTransactionStateMachine(createInitialTransactionState(IDENTITY));

    expect(machine.getState().status).toBe("created");
    machine.transition(makeState("prepared"));
    machine.transition(makeState("executing"));
    machine.transition(makeState("verified"));
    machine.transition(makeState("committing"));
    const committed = machine.transition(makeState("committed"));

    expect(committed.status).toBe("committed");
    expect(isTerminalTransactionStatus(committed.status)).toBe(true);
  });

  it("enforces the complete transition matrix for every (from, to) pair", () => {
    for (const from of ALL_STATUSES) {
      const allowedTargets = new Set(ALLOWED_TRANSACTION_TRANSITIONS[from]);
      const fromState = makeState(from);

      for (const to of ALL_STATUSES) {
        const toState = makeState(to);
        const expectedAllowed = allowedTargets.has(to);

        expect(canTransitionTransactionState(from, to)).toBe(expectedAllowed);

        if (expectedAllowed) {
          const transitioned = transitionTransactionState(fromState, toState);
          expect(transitioned.status).toBe(to);
        } else {
          expect(() => transitionTransactionState(fromState, toState)).toThrowError(
            InvalidTransitionError,
          );
          try {
            transitionTransactionState(fromState, toState);
          } catch (error: unknown) {
            expect(error).toBeInstanceOf(InvalidTransitionError);
            const invalid = error as InvalidTransitionError;
            expect(invalid.code).toBe("INVALID_TRANSACTION_TRANSITION");
            expect(invalid.from).toBe(from);
            expect(invalid.to).toBe(to);
            expect(invalid.transactionId).toBe(IDENTITY.transactionId);
          }
        }
      }
    }
  });

  it("forbids transitioning across mismatched transaction identities", () => {
    const fromState = makeState("created");
    const otherIdentity: TransactionIdentity = {
      ...IDENTITY,
      transactionId: "tx_other_9999",
    };

    expect(() => transitionTransactionState(fromState, makeState("prepared", otherIdentity))).toThrowError(
      InvalidTransitionError,
    );
  });

  it("allows rollback from merge_conflict but never from committed states", () => {
    const conflictMachine = createTransactionStateMachine(makeState("merge_conflict"));
    conflictMachine.transition(makeState("rolling_back"));
    conflictMachine.transition(makeState("rolled_back"));
    expect(conflictMachine.getState().status).toBe("rolled_back");

    const pendingMachine = createTransactionStateMachine(
      makeState("committed_with_cleanup_pending"),
    );
    expect(() => pendingMachine.transition(makeState("rolling_back"))).toThrowError(
      InvalidTransitionError,
    );
    expect(() => pendingMachine.transition(makeState("rolled_back"))).toThrowError(
      InvalidTransitionError,
    );
  });
});

describe("sandbox/domain dependencyStrategy", () => {
  it("defaults to 'none' and accepts 'node-path-readonly'", () => {
    const defaultPlan = validateDependencyStrategy(undefined);
    expect(defaultPlan).toEqual({ ok: true, value: { kind: "none" } });

    const readonlyPlan = validateDependencyStrategy({ kind: "node-path-readonly" });
    expect(readonlyPlan).toEqual({
      ok: true,
      value: { kind: "node-path-readonly", includeTypeRoots: true },
    });
  });

  it("fails closed when explicit-install lacks valid ExecutionAuthorization", () => {
    const missingAuth = validateDependencyStrategy({
      kind: "explicit-install",
      packageManager: "npm",
    });
    expect(missingAuth.ok).toBe(false);
    if (!missingAuth.ok) {
      expect(missingAuth.error.code).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
    }

    const blankGranter = validateDependencyStrategy({
      kind: "explicit-install",
      packageManager: "pnpm",
      authorization: {
        grantedBy: "   ",
        scope: "worktree_dependency_install",
        allowOfflineInstallOnly: true,
      },
    });
    expect(blankGranter.ok).toBe(false);
    if (!blankGranter.ok) {
      expect(blankGranter.error.code).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
    }
  });

  it("builds --ignore-scripts offline install command when explicitly authorized", () => {
    const authorized = validateDependencyStrategy({
      kind: "explicit-install",
      packageManager: "npm",
      authorization: {
        grantedBy: "user:cli",
        scope: "worktree_dependency_install",
        allowOfflineInstallOnly: true,
      },
    });
    expect(authorized.ok).toBe(true);
    if (authorized.ok && authorized.value.kind === "explicit-install") {
      expect(authorized.value.installCommand).toEqual({
        command: "npm",
        args: ["ci", "--offline", "--ignore-scripts"],
      });
    }
  });
});
