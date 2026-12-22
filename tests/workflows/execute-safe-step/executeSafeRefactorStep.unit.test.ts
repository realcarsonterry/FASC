import { describe, expect, it } from "vitest";
import { formatSafeRefactorOutcomeText } from "../../../src/adapters/cli/refactorFormatter.js";
import type {
  MoveSymbolTransformPlan,
  TransformReceipt,
} from "../../../src/languages/contracts/public.js";
import { TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import type {
  AnalysisError,
  PublicApiSnapshot,
  ResidualUnknown,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../../src/modules/analysis/public.js";
import { buildTestTsProjectUnit } from "../../helpers/openTsAnalysis.js";
import {
  createInitialTransactionState,
  createTransactionStateMachine,
} from "../../../src/modules/sandbox/public.js";
import type {
  CommitOutcome,
  ManualRecoveryInfo,
  SandboxError,
  SandboxTransactionState,
} from "../../../src/modules/sandbox/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../../src/modules/verification/public.js";
import type {
  GateStatus,
  VerificationDecision,
  VerificationReport,
} from "../../../src/modules/verification/public.js";
import type { WorkspaceDoctorReport } from "../../../src/modules/workspace/public.js";
import { err, ok } from "../../../src/shared/result.js";
import type { Result } from "../../../src/shared/result.js";
import { parseSymbolId } from "../../../src/shared/symbolId.js";
import type { SymbolId } from "../../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import { createInMemoryEvidenceStore } from "../../../src/workflows/evidence/index.js";
import type { EvidenceStorePort } from "../../../src/workflows/evidence/index.js";
import {
  adaptTransformPlanToPreparedStep,
  executeSafeRefactorStep,
  verifyBlockingUnknownApprovals,
} from "../../../src/workflows/execute-safe-step/index.js";
import type {
  ExecuteSafeRefactorPorts,
  ExecuteSafeRefactorStepInput,
  SafeRefactorAnalysisSessionPort,
  SafeRefactorTransactionPort,
  UnknownApprovalRecord,
} from "../../../src/workflows/execute-safe-step/index.js";

const WORKSPACE_ROOT = "C:\\Users\\Dev\\workspace\\demo-app";
const WORKTREE_PATH = "C:\\Users\\Dev\\AppData\\Local\\Temp\\refact-wt-01";
const BASE_SHA = "1111111111111111111111111111111111111111";
const MERGED_SHA = "2222222222222222222222222222222222222222";
const SOURCE_FP_V1 = "sha256-source-v1";
const SOURCE_FP_V2 = "sha256-source-v2";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) {
    throw new Error(`Invalid workspace path: ${raw}`);
  }
  return res.value;
}

function sym(raw: string): SymbolId {
  const res = parseSymbolId(raw);
  if (!res.ok) {
    throw new Error(`Invalid symbolId: ${raw}`);
  }
  return res.value.raw;
}

const SYMBOL_ID = sym("sym:v1|src/godService.ts|function|buildCustomerNotice");
const SOURCE_FILE = wp("src/godService.ts");
const TARGET_FILE = wp("src/customerNotice.ts");
const TSCONFIG_PATH = wp("tsconfig.json");

function makePlan(sourceFingerprint = SOURCE_FP_V1): MoveSymbolTransformPlan {
  return {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    tsconfigPath: TSCONFIG_PATH,
    symbolId: SYMBOL_ID,
    symbolName: "buildCustomerNotice",
    symbolKind: "function",
    isTypeOnlySymbol: false,
    wasExported: true,
    preserveReExport: true,
    sourceStillReferencesSymbol: false,
    sourceFile: SOURCE_FILE,
    targetFile: TARGET_FILE,
    targetExisted: false,
    sourceFingerprint,
    expectedFileFingerprints: {
      [SOURCE_FILE]: sourceFingerprint,
      [TARGET_FILE]: null,
    },
    importExtensionStyle: "ts-extension",
    reExport: {
      file: SOURCE_FILE,
      targetSpecifier: "./customerNotice.ts",
      symbolName: "buildCustomerNotice",
      isTypeOnly: false,
    },
    importUpdates: [],
    fileChanges: [
      {
        file: SOURCE_FILE,
        action: "modify",
        role: "source",
        expectedBeforeFingerprint: sourceFingerprint,
      },
      {
        file: TARGET_FILE,
        action: "create",
        role: "target",
        expectedBeforeFingerprint: null,
      },
    ],
    planFingerprint: `plan-fp-${sourceFingerprint}`,
  };
}

function makeReceipt(plan: MoveSymbolTransformPlan): TransformReceipt {
  return {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    planFingerprint: plan.planFingerprint,
    symbolId: plan.symbolId,
    sourceFile: plan.sourceFile,
    targetFile: plan.targetFile,
    preserveReExport: plan.preserveReExport,
    appliedFiles: [
      {
        path: SOURCE_FILE,
        action: "modify",
        role: "source",
        beforeFingerprint: plan.sourceFingerprint,
        afterFingerprint: "sha256-source-after",
        byteDelta: -120,
      },
      {
        path: TARGET_FILE,
        action: "create",
        role: "target",
        beforeFingerprint: null,
        afterFingerprint: "sha256-target-after",
        byteDelta: 180,
      },
    ],
    untouchedFilesCount: 5,
    syntaxVerified: true,
  };
}

function makeGateReport(decision: VerificationDecision, gateStatus: GateStatus): VerificationReport {
  return {
    schemaVersion: "1.0",
    decision,
    decisionReason: `Decision is ${decision}`,
    policy: DEFAULT_REFACTOR_VERIFICATION_POLICY,
    gates: [
      {
        gateId: "typecheck",
        status: gateStatus,
        reasonCode: gateStatus === "passed" ? "PASSED" : "NEW_TYPE_ERRORS",
        summary: `typecheck ${gateStatus}`,
        durationMs: 5,
        warnings: [],
        details: {
          kind: "typecheck",
          mode: "diff",
          baselineErrorCount: 0,
          candidateErrorCount: gateStatus === "failed" ? 1 : 0,
          preExistingErrorCount: 0,
          newErrorCount: gateStatus === "failed" ? 1 : 0,
          resolvedErrorCount: 0,
          newErrors: [],
          baselineDisclosed: false,
        },
      },
    ],
    summary: {
      totalGates: 1,
      passed: gateStatus === "passed" ? 1 : 0,
      failed: gateStatus === "failed" ? 1 : 0,
      skipped: gateStatus === "skipped" ? 1 : 0,
      needsApproval: gateStatus === "needs_approval" ? 1 : 0,
      inconclusive: gateStatus === "inconclusive" ? 1 : 0,
    },
    actionableFeedback: [],
    limitations: ["Bounded verification evidence."],
  };
}

interface FakeHarnessOptions {
  readonly sourceFingerprint?: string;
  readonly unknowns?: readonly ResidualUnknown[];
  readonly gateReport?: VerificationReport;
  readonly onVerifyThrow?: Error;
  readonly onBaselineDiagnosticsThrow?: Error;
  readonly onBaselinePublicApiError?: AnalysisError;
  readonly commitMode?: "committed" | "cleanup_warning" | "merge_conflict";
  readonly rollbackThrows?: Error;
}

function createFakeHarness(options: FakeHarnessOptions = {}) {
  const events: string[] = [];
  const plan = makePlan(options.sourceFingerprint ?? SOURCE_FP_V1);
  const innerStore = createInMemoryEvidenceStore({ maxEntries: 50 });

  const trackedEvidenceStore: EvidenceStorePort = {
    async save(record) {
      events.push("evidenceStore.save");
      await innerStore.save(record);
    },
    getById: (id) => innerStore.getById(id),
    listSummary: (input) => innerStore.listSummary(input),
  };

  let commitCalls = 0;
  let rollbackCalls = 0;
  let sandboxBeginCalls = 0;
  let applyCalls = 0;
  let mainScanUnknownsCalls = 0;
  let mainCollectDiagnosticsCalls = 0;
  let mainCapturePublicApiCalls = 0;
  const sessionTargets: string[] = [];

  const identity = {
    transactionId: "tx_01",
    baseBranch: "main",
    baseSha: BASE_SHA,
    tempBranch: "fasc/tx_01",
  };
  const sm = createTransactionStateMachine(createInitialTransactionState(identity));
  sm.transition({ ...identity, status: "prepared", worktreeHint: "refact-wt-01" });

  const fakeTx: SafeRefactorTransactionPort = {
    id: identity.transactionId,
    baseBranch: identity.baseBranch,
    baseSha: identity.baseSha,
    tempBranch: identity.tempBranch,
    worktreePath: WORKTREE_PATH,
    dependencyContext: {
      strategyKind: "none",
      envOverrides: {},
      tsTypeRoots: [],
      readonlyDependencyLookupRoots: [],
      installCommand: null,
      limitations: ["Git worktree is not an OS-level sandbox."],
    },
    getState: () => sm.getState(),
    markExecuting: () => {
      events.push("tx.markExecuting");
      return sm.transition({ ...identity, status: "executing", worktreeHint: "refact-wt-01" });
    },
    markVerified: () => {
      events.push("tx.markVerified");
      return sm.transition({ ...identity, status: "verified", worktreeHint: "refact-wt-01" });
    },
    commit: async (): Promise<Result<CommitOutcome, SandboxError>> => {
      commitCalls += 1;
      events.push("tx.commit");
      sm.transition({ ...identity, status: "committing", worktreeHint: "refact-wt-01" });

      if (options.commitMode === "cleanup_warning") {
        const manualRecovery: ManualRecoveryInfo = {
          tempBranch: identity.tempBranch,
          worktreeRelativeHint: "refact-wt-01",
          suggestedCommands: [
            `git worktree remove --force <managed-temp>/refact-wt-01`,
            `git branch -d ${identity.tempBranch}`,
          ],
        };
        const state = sm.transition({
          ...identity,
          status: "committed_with_cleanup_pending",
          mergedCommitSha: MERGED_SHA,
          cleanupErrors: [`worktree remove failed: EBUSY ${WORKTREE_PATH}`],
          manualRecovery,
        });
        return ok({ kind: "committed_with_cleanup_pending", state });
      }

      if (options.commitMode === "merge_conflict") {
        const state = sm.transition({
          ...identity,
          status: "merge_conflict",
          worktreeHint: "refact-wt-01",
          observedBranch: "main",
          observedHeadSha: "9999999999999999999999999999999999999999",
          reason: "Main branch advanced during transaction.",
        });
        return ok({ kind: "merge_conflict", state });
      }

      const state = sm.transition({
        ...identity,
        status: "committed",
        mergedCommitSha: MERGED_SHA,
      });
      return ok({ kind: "committed", state });
    },
    rollback: async (): Promise<Result<SandboxTransactionState, SandboxError>> => {
      rollbackCalls += 1;
      events.push("tx.rollback");
      if (options.rollbackThrows !== undefined) {
        throw options.rollbackThrows;
      }
      const fromStatus = sm.getState().status;
      sm.transition({ ...identity, status: "rolling_back", fromStatus });
      const rolledBack = sm.transition({
        ...identity,
        status: "rolled_back",
        cleanupWarnings: [],
      });
      return ok(rolledBack);
    },
  };

  const testUnit = buildTestTsProjectUnit(TSCONFIG_PATH);
  const emptyDiagnostics: TypeDiagnosticsReport = {
    languageId: TYPESCRIPT_LANGUAGE_ID,
    projectId: testUnit.projectId,
    analyzer: { name: "typescript", version: "6.0.3" },
    summary: { total: 0, errorCount: 0, warningCount: 0, suggestionCount: 0, messageCount: 0 },
    diagnostics: [],
  };
  const emptyApi: PublicApiSnapshot = {
    schemaVersion: "3.0",
    identityVersion: "ts-identity-1.0",
    scopeFingerprint: "ts-scope-fp-1",
    languageId: TYPESCRIPT_LANGUAGE_ID,
    entryFiles: [wp("src/index.ts")],
    scope: {
      projectId: testUnit.projectId,
      mode: "auto",
      logicalEntries: ["."],
      entryFiles: [wp("src/index.ts")],
      buildConditionFingerprint: "explicit-entries",
    },
    coverage: { protectedCount: 0, limitations: [] },
    analyzer: { name: "typescript", version: "6.0.3" },
    configFingerprint: {
      hash: "fp-1",
      options: { strict: true },
    },
    exportCount: 1,
    exports: [],
  };

  const doctorReport: WorkspaceDoctorReport = {
    descriptor: {
      workspaceId: "ws_demo",
      name: "demo-app",
      projects: [testUnit],
      unmanagedPaths: [],
      tsconfigPath: TSCONFIG_PATH,
      revision: { kind: "git", value: BASE_SHA, dirty: false, gitScope: "repo-root" },
      submodulePaths: [],
    },
    status: "healthy",
    checks: [],
  };

  const ports: ExecuteSafeRefactorPorts = {
    inspectWorkspace: async () => ok(doctorReport),
    openAnalysisSession: async (input) => {
      sessionTargets.push(input.targetPath);
      const isCandidate = input.targetPath === WORKTREE_PATH;
      const label = isCandidate ? "candidateProject" : "mainProject";
      events.push(`${label}.open`);
      const session: SafeRefactorAnalysisSessionPort = {
        scanUnknowns: async (): Promise<Result<UnknownScanReport, never>> => {
          if (!isCandidate) {
            mainScanUnknownsCalls += 1;
          }
          return ok({
            summary: {
              total: options.unknowns?.length ?? 0,
              bySeverity: {
                blocking: (options.unknowns ?? []).filter((u) => u.severity === "blocking").length,
                warning: 0,
                info: 0,
              },
              byCategory: {
                dynamic_import: (options.unknowns ?? []).length,
                dynamic_execution: 0,
                metaprogramming: 0,
                type_bypass: 0,
                unsupported_syntax: 0,
                cross_language_boundary: 0,
                eval_call: 0,
                new_function: 0,
                unresolved_import: 0,
                explicit_any: 0,
              },
            },
            items: options.unknowns ?? [],
            limitations: ["Static analysis limitation."],
          });
        },
        collectTypeDiagnostics: async () => {
          if (!isCandidate) {
            mainCollectDiagnosticsCalls += 1;
            if (options.onBaselineDiagnosticsThrow !== undefined) {
              throw options.onBaselineDiagnosticsThrow;
            }
          }
          return ok(emptyDiagnostics);
        },
        capturePublicApi: async () => {
          if (!isCandidate) {
            mainCapturePublicApiCalls += 1;
            if (options.onBaselinePublicApiError !== undefined) {
              return err(options.onBaselinePublicApiError);
            }
          }
          return ok(emptyApi);
        },
        captureArchitectureFitness: async () =>
          ok({
            cycleCount: 0,
            cycles: [],
            escapeHatches: [],
            fileComplexity: [],
          }),
        dispose: async () => {
          events.push(`${label}.dispose`);
        },
      };
      return ok(session);
    },
    planMoveSymbol: () => ok(plan),
    planRenameSymbol: () =>
      err({ code: "SYMBOL_NOT_FOUND", message: "Rename not configured in move harness." }),
    applyTransformPlan: () => {
      applyCalls += 1;
      events.push("applyTransformPlan");
      return ok(makeReceipt(plan));
    },
    sandboxManager: {
      begin: async () => {
        sandboxBeginCalls += 1;
        events.push("sandbox.begin");
        return ok(fakeTx);
      },
    },
    runVerificationPipeline: async () => {
      events.push("verification.run");
      if (options.onVerifyThrow !== undefined) {
        throw options.onVerifyThrow;
      }
      return options.gateReport ?? makeGateReport("safe_to_commit", "passed");
    },
    evidenceStore: trackedEvidenceStore,
    generateEvidenceId: () => "evd_test_01",
    now: () => new Date("2026-12-02T12:00:00.000Z"),
  };

  const baseInput: ExecuteSafeRefactorStepInput = {
    targetPath: WORKSPACE_ROOT,
    transform: {
      kind: "moveSymbol",
      symbolId: SYMBOL_ID,
      targetFile: TARGET_FILE,
      preserveReExport: true,
    },
  };

  return {
    ports,
    baseInput,
    plan,
    events,
    evidenceStore: trackedEvidenceStore,
    getStats: () => ({
      commitCalls,
      rollbackCalls,
      sandboxBeginCalls,
      applyCalls,
      sessionTargets,
      mainSessionOpenCalls: sessionTargets.filter((target) => target === WORKSPACE_ROOT).length,
      candidateSessionOpenCalls: sessionTargets.filter((target) => target === WORKTREE_PATH).length,
      mainScanUnknownsCalls,
      mainCollectDiagnosticsCalls,
      mainCapturePublicApiCalls,
    }),
  };
}

describe("executeSafeRefactorStep (behavioral fake ports)", () => {
  it("completes the full happy path, isolates candidate TS Project in worktree, enforces strict ordering, and saves Evidence", async () => {
    const harness = createFakeHarness();
    const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);

    expect(outcome.status).toBe("committed");
    if (outcome.status === "committed") {
      expect(outcome.evidenceId).toBe("evd_test_01");
      expect(outcome.baseSha).toBe(BASE_SHA);
      expect(outcome.mergedCommitSha).toBe(MERGED_SHA);
      expect(outcome.transactionState).toBe("committed");
    }

    const stats = harness.getStats();
    expect(stats.commitCalls).toBe(1);
    expect(stats.rollbackCalls).toBe(0);
    // Candidate session MUST target worktreePath, never reusing main workspace Project.
    expect(stats.sessionTargets).toContain(WORKTREE_PATH);

    // Strict M3 state progression and resource disposal ordering:
    // tx.markExecuting -> applyTransformPlan -> candidateProject.dispose -> tx.commit -> evidenceStore.save
    expect(harness.events.indexOf("tx.markExecuting")).toBeLessThan(
      harness.events.indexOf("applyTransformPlan"),
    );
    expect(harness.events.indexOf("candidateProject.dispose")).toBeGreaterThan(-1);
    expect(harness.events.indexOf("candidateProject.dispose")).toBeLessThan(
      harness.events.indexOf("tx.commit"),
    );
    expect(harness.events.indexOf("tx.commit")).toBeLessThan(
      harness.events.indexOf("evidenceStore.save"),
    );

    const stored = await harness.evidenceStore.getById("evd_test_01");
    expect(stored).not.toBeNull();
    expect(stored?.schemaVersion).toBe("1.0");
    expect(stored?.outcome).toBe("committed");
    expect(stored?.planFingerprint).toBe(harness.plan.planFingerprint);
    expect(stored?.mergedCommitSha).toBe(MERGED_SHA);
  });

  it("supports dryRun without opening sandbox or writing files, while persisting Evidence", async () => {
    const harness = createFakeHarness();
    const outcome = await executeSafeRefactorStep(harness.ports, {
      ...harness.baseInput,
      dryRun: true,
    });

    expect(outcome.status).toBe("dry_run_ready");
    const stats = harness.getStats();
    expect(stats.sandboxBeginCalls).toBe(0);
    expect(stats.applyCalls).toBe(0);
    expect((await harness.evidenceStore.getById("evd_test_01"))?.outcome).toBe("dry_run_ready");
  });

  it("blocks on associated blocking unknown, allows valid fingerprint+scope approval, and invalidates approval when source fingerprint or scope changes", async () => {
    const blockingUnknown: ResidualUnknown = {
      id: "dynamic_import:src/godService.ts:12:3",
      category: "dynamic_import",
      severity: "blocking",
      file: SOURCE_FILE,
      position: { line: 12, column: 3 },
      reason: "Dynamic import expression cannot be statically resolved.",
      impact: "Hidden references may exist.",
      suggestedAction: "Review manually.",
    };

    // 1. Default: blocked without approval
    const blockedHarness = createFakeHarness({ unknowns: [blockingUnknown] });
    const blockedOutcome = await executeSafeRefactorStep(
      blockedHarness.ports,
      blockedHarness.baseInput,
    );
    expect(blockedOutcome.status).toBe("blocked");
    if (blockedOutcome.status === "blocked") {
      expect(blockedOutcome.reason.code).toBe("BLOCKING_UNKNOWN_REQUIRES_APPROVAL");
      expect(blockedOutcome.approvals[0]?.status).toBe("missing_approval");
    }
    expect(blockedHarness.getStats().sandboxBeginCalls).toBe(0);

    // 2. Valid approval (unknownId + sourceFingerprint + scope) -> committed
    const validApproval: UnknownApprovalRecord = {
      unknownId: blockingUnknown.id,
      sourceFingerprint: SOURCE_FP_V1,
      scope: {
        operation: "moveSymbol",
        symbolId: SYMBOL_ID,
        sourceFile: SOURCE_FILE,
        targetFile: TARGET_FILE,
      },
      approvedBy: "reviewer@team",
      reason: "Verified dynamic import only loads plugin entrypoints, not buildCustomerNotice.",
    };
    const approvedHarness = createFakeHarness({
      sourceFingerprint: SOURCE_FP_V1,
      unknowns: [blockingUnknown],
    });
    const approvedOutcome = await executeSafeRefactorStep(approvedHarness.ports, {
      ...approvedHarness.baseInput,
      approvals: [validApproval],
    });
    expect(approvedOutcome.status).toBe("committed");
    expect(approvedOutcome.approvals[0]?.status).toBe("approved");

    // 3. Source changes (SOURCE_FP_V2) -> old approval MUST be invalidated
    const staleHarness = createFakeHarness({
      sourceFingerprint: SOURCE_FP_V2,
      unknowns: [blockingUnknown],
    });
    const staleOutcome = await executeSafeRefactorStep(staleHarness.ports, {
      ...staleHarness.baseInput,
      approvals: [validApproval],
    });
    expect(staleOutcome.status).toBe("blocked");
    if (staleOutcome.status === "blocked") {
      expect(staleOutcome.reason.code).toBe("APPROVAL_FINGERPRINT_MISMATCH");
      expect(staleOutcome.approvals[0]?.status).toBe("fingerprint_mismatch");
    }
    expect(staleHarness.getStats().sandboxBeginCalls).toBe(0);

    // 4. Scope mismatch -> rejected
    const wrongScopeApproval: UnknownApprovalRecord = {
      ...validApproval,
      scope: {
        operation: "moveSymbol",
        symbolId: SYMBOL_ID,
        sourceFile: SOURCE_FILE,
        targetFile: wp("src/otherFile.ts"),
      },
    };
    const scopeCheck = verifyBlockingUnknownApprovals({
      step: adaptTransformPlanToPreparedStep(makePlan(SOURCE_FP_V1)),
      unknowns: [blockingUnknown],
      approvals: [wrongScopeApproval],
    });
    expect(scopeCheck.approved).toBe(false);
    expect(scopeCheck.failure?.code).toBe("APPROVAL_SCOPE_MISMATCH");

    // 5. Newly created target file (expectedFileFingerprints[TARGET_FILE] === null) fail-closed safety
    const targetFileUnknown: ResidualUnknown = {
      ...blockingUnknown,
      id: "dynamic_import:src/customerNotice.ts:1:1",
      file: TARGET_FILE,
    };
    const nullFpCheck = verifyBlockingUnknownApprovals({
      step: adaptTransformPlanToPreparedStep(makePlan(SOURCE_FP_V1)),
      unknowns: [targetFileUnknown],
      approvals: [{ ...validApproval, unknownId: targetFileUnknown.id }],
    });
    expect(nullFpCheck.approved).toBe(false);
    expect(nullFpCheck.failure?.code).toBe("APPROVAL_FINGERPRINT_MISMATCH");
  });

  it("never commits and always rolls back when verification returns failed, inconclusive, or needs_approval, disposing candidateProject BEFORE rollback", async () => {
    const cases: readonly {
      readonly decision: VerificationDecision;
      readonly gateStatus: GateStatus;
      readonly expectedCode: string;
    }[] = [
      { decision: "blocked", gateStatus: "failed", expectedCode: "VERIFICATION_BLOCKED" },
      { decision: "inconclusive", gateStatus: "inconclusive", expectedCode: "VERIFICATION_INCONCLUSIVE" },
      {
        decision: "requires_human_approval",
        gateStatus: "needs_approval",
        expectedCode: "VERIFICATION_REQUIRES_APPROVAL",
      },
    ];

    for (const testCase of cases) {
      const harness = createFakeHarness({
        gateReport: makeGateReport(testCase.decision, testCase.gateStatus),
      });
      const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);

      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe(testCase.expectedCode);
        expect(outcome.gateReport?.decision).toBe(testCase.decision);
      }
      expect(harness.getStats().commitCalls).toBe(0);
      expect(harness.getStats().rollbackCalls).toBe(1);
      expect(harness.events.indexOf("candidateProject.dispose")).toBeLessThan(
        harness.events.indexOf("tx.rollback"),
      );
      expect(harness.events.indexOf("tx.rollback")).toBeLessThan(
        harness.events.indexOf("evidenceStore.save"),
      );
    }
  });

  it("preserves original business exception when rollback also throws, still disposing candidateProject before rollback and redacting paths", async () => {
    const harness = createFakeHarness({
      onVerifyThrow: new Error(`Original verification crash in ${WORKTREE_PATH}\\src\\godService.ts`),
      rollbackThrows: new Error(`Rollback failed in ${WORKTREE_PATH}`),
    });

    const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);

    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.reason.code).toBe("UNEXPECTED_EXECUTION_ERROR");
      expect(outcome.reason.message).toContain("Original verification crash");
      expect(outcome.reason.message).not.toContain("AppData");
      expect(outcome.reason.message).not.toMatch(/[a-zA-Z]:\\/);
      expect(
        outcome.cleanupDiagnostics.some(
          (diag) =>
            diag.stage === "sandbox_rollback" &&
            diag.severity === "error" &&
            diag.message.includes("Rollback failed"),
        ),
      ).toBe(true);
    }

    // Candidate AST Project MUST still be disposed strictly before rollback attempt.
    expect(harness.events.indexOf("candidateProject.dispose")).toBeLessThan(
      harness.events.indexOf("tx.rollback"),
    );
    expect(harness.events.indexOf("tx.rollback")).toBeLessThan(
      harness.events.indexOf("evidenceStore.save"),
    );

    const stored = await harness.evidenceStore.getById("evd_test_01");
    expect(stored?.error?.message).toContain("Original verification crash");
    expect(JSON.stringify(stored)).not.toContain("AppData");
  });

  it("returns committed_with_cleanup_warning (never rolled_back) when merge succeeds but worktree cleanup fails", async () => {
    const harness = createFakeHarness({ commitMode: "cleanup_warning" });
    const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);

    expect(outcome.status).toBe("committed_with_cleanup_warning");
    expect(harness.getStats().commitCalls).toBe(1);
    expect(harness.getStats().rollbackCalls).toBe(0);

    if (outcome.status === "committed_with_cleanup_warning") {
      expect(outcome.mergedCommitSha).toBe(MERGED_SHA);
      expect(outcome.transactionState).toBe("committed_with_cleanup_pending");
      expect(outcome.manualRecovery.tempBranch).toBe("fasc/tx_01");
      expect(outcome.manualRecovery.suggestedCommands.length).toBeGreaterThan(0);
      expect(outcome.cleanupDiagnostics.length).toBeGreaterThan(0);
      expect(outcome.cleanupDiagnostics[0]?.message).not.toContain("AppData");
    }

    const formatted = formatSafeRefactorOutcomeText(outcome);
    expect(formatted).toContain("[WARNING]");
    expect(formatted).toContain("Manual Recovery");
    expect(formatted).not.toContain("AppData");

    const stored = await harness.evidenceStore.getById("evd_test_01");
    expect(stored?.outcome).toBe("committed_with_cleanup_warning");
    expect(stored?.mergedCommitSha).toBe(MERGED_SHA);
    expect(stored?.manualRecovery).not.toBeNull();
  });

  it("rolls back cleanly on merge_conflict and preserves MERGE_CONFLICT error code", async () => {
    const harness = createFakeHarness({ commitMode: "merge_conflict" });
    const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);

    expect(outcome.status).toBe("rolled_back");
    if (outcome.status === "rolled_back") {
      expect(outcome.reason.code).toBe("MERGE_CONFLICT");
    }
    expect(harness.getStats().rollbackCalls).toBe(1);
    expect((await harness.evidenceStore.getById("evd_test_01"))?.outcome).toBe("rolled_back");
  });

  it("rejects dirty workspace in preflight before starting sandbox", async () => {
    const harness = createFakeHarness();
    const dirtyPorts: ExecuteSafeRefactorPorts = {
      ...harness.ports,
      inspectWorkspace: async () =>
        ok({
          descriptor: {
            workspaceId: "ws_demo",
            name: "demo-app",
            projects: [buildTestTsProjectUnit(TSCONFIG_PATH)],
            unmanagedPaths: [],
            tsconfigPath: TSCONFIG_PATH,
            revision: { kind: "git", value: BASE_SHA, dirty: true, gitScope: "repo-root" },
            submodulePaths: [],
          },
          status: "degraded",
          checks: [],
        }),
    };

    const outcome = await executeSafeRefactorStep(dirtyPorts, harness.baseInput);
    expect(outcome.status).toBe("blocked");
    if (outcome.status === "blocked") {
      expect(outcome.reason.code).toBe("DIRTY_WORKSPACE");
    }
    expect(harness.getStats().sandboxBeginCalls).toBe(0);
    expect((await harness.evidenceStore.getById("evd_test_01"))?.outcome).toBe("blocked");
  });

  it("handles sandbox begin failure gracefully without throwing", async () => {
    const harness = createFakeHarness();
    const failingBeginPorts: ExecuteSafeRefactorPorts = {
      ...harness.ports,
      sandboxManager: {
        begin: async () => err({ code: "REPO_WRITE_LOCKED", message: "Locked by another tx." }),
      },
    };
    const outcome = await executeSafeRefactorStep(failingBeginPorts, harness.baseInput);
    expect(outcome.status).toBe("blocked");
    if (outcome.status === "blocked") {
      expect(outcome.reason.code).toBe("REPO_WRITE_LOCKED");
    }
    expect((await harness.evidenceStore.getById("evd_test_01"))?.error?.code).toBe("REPO_WRITE_LOCKED");
  });

  it("opens main workspace analysis session strictly once on non-dryRun commit and disposes it before sandbox.begin", async () => {
    const harness = createFakeHarness();
    const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);

    expect(outcome.status).toBe("committed");
    const stats = harness.getStats();
    expect(stats.mainSessionOpenCalls).toBe(1);
    expect(stats.candidateSessionOpenCalls).toBe(1);
    expect(stats.sessionTargets).toHaveLength(2);
    expect(stats.mainScanUnknownsCalls).toBe(1);
    expect(stats.mainCollectDiagnosticsCalls).toBe(1);
    expect(stats.mainCapturePublicApiCalls).toBe(1);
    expect(harness.events.indexOf("mainProject.dispose")).toBeGreaterThan(-1);
    expect(harness.events.indexOf("mainProject.dispose")).toBeLessThan(
      harness.events.indexOf("sandbox.begin"),
    );
  });

  it("short-circuits baseline diagnostics and public API capture on dryRun and blocking-unknown paths", async () => {
    const dryRunHarness = createFakeHarness();
    const dryRunOutcome = await executeSafeRefactorStep(dryRunHarness.ports, {
      ...dryRunHarness.baseInput,
      dryRun: true,
    });
    expect(dryRunOutcome.status).toBe("dry_run_ready");
    const dryStats = dryRunHarness.getStats();
    expect(dryStats.mainSessionOpenCalls).toBe(1);
    expect(dryStats.candidateSessionOpenCalls).toBe(0);
    expect(dryStats.mainScanUnknownsCalls).toBe(1);
    expect(dryStats.mainCollectDiagnosticsCalls).toBe(0);
    expect(dryStats.mainCapturePublicApiCalls).toBe(0);

    const blockingUnknown: ResidualUnknown = {
      id: "dynamic_import:src/godService.ts:12:3",
      category: "dynamic_import",
      severity: "blocking",
      file: SOURCE_FILE,
      position: { line: 12, column: 3 },
      reason: "Dynamic import expression cannot be statically resolved.",
      impact: "Hidden references may exist.",
      suggestedAction: "Review manually.",
    };
    const blockedHarness = createFakeHarness({ unknowns: [blockingUnknown] });
    const blockedOutcome = await executeSafeRefactorStep(
      blockedHarness.ports,
      blockedHarness.baseInput,
    );
    expect(blockedOutcome.status).toBe("blocked");
    if (blockedOutcome.status === "blocked") {
      expect(blockedOutcome.reason.code).toBe("BLOCKING_UNKNOWN_REQUIRES_APPROVAL");
    }
    const blockedStats = blockedHarness.getStats();
    expect(blockedStats.mainSessionOpenCalls).toBe(1);
    expect(blockedStats.candidateSessionOpenCalls).toBe(0);
    expect(blockedStats.mainScanUnknownsCalls).toBe(1);
    expect(blockedStats.mainCollectDiagnosticsCalls).toBe(0);
    expect(blockedStats.mainCapturePublicApiCalls).toBe(0);
  });

  it("blocks at preflight with zero writes when the required Public API scope is an application (D-04)", async () => {
    const harness = createFakeHarness({
      onBaselinePublicApiError: {
        code: "PUBLIC_API_APPLICATION_MODE",
        message:
          "The project is declared as an application: no Public API protection scope exists, so the Public API gate is not executed.",
      },
    });
    const outcome = await executeSafeRefactorStep(harness.ports, {
      ...harness.baseInput,
      publicApiScope: { mode: "application" },
    });
    expect(outcome.status).toBe("blocked");
    if (outcome.status === "blocked") {
      expect(outcome.reason.code).toBe("PUBLIC_API_APPLICATION_MODE");
      expect(outcome.reason.message).toContain("Public API gate is required");
      expect(outcome.reason.message).toContain(
        "policy allows it AND an already-passed alternative verification",
      );
      expect(outcome.reason.message).not.toContain("not available yet");
      expect(outcome.reason.message).toContain("--alternative-verification project_tests");
      expect(outcome.reason.message).toContain("--allow-exec");
    }
    const stats = harness.getStats();
    expect(stats.sandboxBeginCalls).toBe(0);
    expect(stats.applyCalls).toBe(0);
    expect(stats.candidateSessionOpenCalls).toBe(0);
  });

  it("preserves failed outcome semantics when baseline capture fails inside the merged main session", async () => {
    const harness = createFakeHarness({
      onBaselineDiagnosticsThrow: new Error(
        `Baseline diagnostics crashed in ${WORKSPACE_ROOT}\\src\\godService.ts`,
      ),
    });
    const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);

    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") {
      expect(outcome.reason.code).toBe("UNEXPECTED_EXECUTION_ERROR");
      expect(outcome.reason.message).toContain("<workspace>");
      expect(outcome.reason.message).not.toContain("Users");
    }
    const stats = harness.getStats();
    expect(stats.mainSessionOpenCalls).toBe(1);
    expect(stats.sandboxBeginCalls).toBe(0);
    expect(harness.events).toContain("mainProject.dispose");
  });
});
