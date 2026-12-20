import { describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import type { CliApplication, CliIo } from "../../../src/adapters/cli/types.js";
import { applySafeRefactorArgsSchema } from "../../../src/adapters/mcp/schemas/index.js";
import type { MoveSymbolTransformPlan, TransformReceipt } from "../../../src/languages/contracts/public.js";
import { TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import type {
  PublicApiSnapshot,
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
  SandboxError,
  WorktreeDependencyContext,
} from "../../../src/modules/sandbox/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
} from "../../../src/modules/verification/public.js";
import type {
  ControlledProcessRequest,
  ControlledProcessResult,
  ProcessRunnerPort,
  VerificationReport,
} from "../../../src/modules/verification/public.js";
import type { WorkspaceDoctorReport } from "../../../src/modules/workspace/public.js";
import { resolveSafePackageManagerCommand } from "../../../src/platform/process/packageManagerRunner.js";
import { ok } from "../../../src/shared/result.js";
import type { Result } from "../../../src/shared/result.js";
import { parseSymbolId } from "../../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import { createInMemoryEvidenceStore } from "../../../src/workflows/evidence/index.js";
import { executeSafeRefactorStep } from "../../../src/workflows/execute-safe-step/index.js";
import type {
  ExecuteSafeRefactorPorts,
  ExecuteSafeRefactorStepInput,
  SafeRefactorTransactionPort,
} from "../../../src/workflows/execute-safe-step/index.js";

function mustPath(raw: string) {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid path: ${raw}`);
  }
  return parsed.value;
}

function mustSymbol(raw: string) {
  const parsed = parseSymbolId(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid symbol: ${raw}`);
  }
  return parsed.value.raw;
}

const TSCONFIG = mustPath("tsconfig.json");
const SRC_FILE = mustPath("src/a.ts");
const TARGET_FILE = mustPath("src/b.ts");
const SUBMODULE_DIR = mustPath("vendor/sub");
const SUBMODULE_TARGET = mustPath("vendor/sub/moved.ts");
const SYMBOL_ID = mustSymbol("sym:v1|src/a.ts|function|helper");
const BASE_SHA = "1111111111111111111111111111111111111111";
const MERGED_SHA = "2222222222222222222222222222222222222222";
const WORKSPACE_ROOT = "C:\\repos\\demo";
const WORKTREE_PATH = "C:\\tmp\\fasc\\t_1";

function buildPlan(targetFile = TARGET_FILE): MoveSymbolTransformPlan {
  return {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    planFingerprint: "plan_fp_m11",
    tsconfigPath: TSCONFIG,
    symbolId: SYMBOL_ID,
    symbolName: "helper",
    symbolKind: "function",
    isTypeOnlySymbol: false,
    wasExported: true,
    preserveReExport: true,
    sourceStillReferencesSymbol: false,
    sourceFile: SRC_FILE,
    targetFile,
    targetExisted: false,
    sourceFingerprint: "fp_src",
    expectedFileFingerprints: { [SRC_FILE]: "fp_src", [targetFile]: null },
    importExtensionStyle: "js-extension",
    reExport: null,
    importUpdates: [],
    fileChanges: [
      { file: SRC_FILE, action: "modify", role: "source", expectedBeforeFingerprint: "fp_src" },
      { file: targetFile, action: "create", role: "target", expectedBeforeFingerprint: null },
    ],
  };
}

function buildReceipt(targetFile = TARGET_FILE): TransformReceipt {
  return {
    schemaVersion: "1.0",
    operation: "moveSymbol",
    planFingerprint: "plan_fp_m11",
    symbolId: SYMBOL_ID,
    sourceFile: SRC_FILE,
    targetFile,
    preserveReExport: true,
    appliedFiles: [
      {
        path: SRC_FILE,
        action: "modify",
        role: "source",
        beforeFingerprint: "fp_src",
        afterFingerprint: "fp_src_after",
        byteDelta: -10,
      },
      {
        path: targetFile,
        action: "create",
        role: "target",
        beforeFingerprint: null,
        afterFingerprint: "fp_target_after",
        byteDelta: 20,
      },
    ],
    untouchedFilesCount: 1,
    syntaxVerified: true,
  };
}

function buildPassedReport(): VerificationReport {
  return {
    schemaVersion: "1.0",
    decision: "safe_to_commit",
    decisionReason: "All required gates passed.",
    policy: DEFAULT_REFACTOR_VERIFICATION_POLICY,
    gates: [
      {
        gateId: "typecheck",
        status: "passed",
        reasonCode: "PASSED",
        summary: "No new diagnostics.",
        durationMs: 5,
        warnings: [],
        details: {
          kind: "typecheck",
          mode: "diff",
          baselineErrorCount: 0,
          candidateErrorCount: 0,
          newErrorCount: 0,
          preExistingErrorCount: 0,
          resolvedErrorCount: 0,
          baselineDisclosed: true,
          newErrors: [],
        },
      },
    ],
    summary: {
      totalGates: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      needsApproval: 0,
      inconclusive: 0,
    },
    actionableFeedback: [],
    limitations: [],
  };
}

function createFakeWorkflow(opts: {
  readonly submodulePaths?: readonly ReturnType<typeof mustPath>[];
  readonly targetFile?: ReturnType<typeof mustPath>;
  readonly dependencyContext?: WorktreeDependencyContext;
  readonly processRunner?: ProcessRunnerPort;
}) {
  const events: string[] = [];
  let rollbackCalls = 0;
  let commitCalls = 0;
  const targetFile = opts.targetFile ?? TARGET_FILE;
  const plan = buildPlan(targetFile);
  const receipt = buildReceipt(targetFile);
  const evidenceStore = createInMemoryEvidenceStore();

  const identity = {
    transactionId: "t_m11_01",
    baseBranch: "main",
    baseSha: BASE_SHA,
    tempBranch: "fasc/tx/t_m11_01",
  };
  const sm = createTransactionStateMachine(createInitialTransactionState(identity));
  sm.transition({ ...identity, status: "prepared", worktreeHint: "t_m11_01" });

  const tx: SafeRefactorTransactionPort = {
    id: identity.transactionId,
    baseBranch: identity.baseBranch,
    baseSha: identity.baseSha,
    tempBranch: identity.tempBranch,
    worktreePath: WORKTREE_PATH,
    dependencyContext: opts.dependencyContext ?? {
      strategyKind: "none",
      envOverrides: {},
      tsTypeRoots: [],
      readonlyDependencyLookupRoots: [],
      installCommand: null,
      limitations: [],
    },
    getState: () => sm.getState(),
    markExecuting: () => {
      events.push("tx.markExecuting");
      return sm.transition({ ...identity, status: "executing", worktreeHint: "t_m11_01" });
    },
    markVerified: () => {
      events.push("tx.markVerified");
      return sm.transition({ ...identity, status: "verified", worktreeHint: "t_m11_01" });
    },
    commit: async (): Promise<Result<CommitOutcome, SandboxError>> => {
      commitCalls += 1;
      events.push("tx.commit");
      sm.transition({ ...identity, status: "committing", worktreeHint: "t_m11_01" });
      const committed = sm.transition({
        ...identity,
        status: "committed",
        mergedCommitSha: MERGED_SHA,
      });
      return ok({ kind: "committed", state: committed });
    },
    rollback: async () => {
      rollbackCalls += 1;
      events.push("tx.rollback");
      sm.transition({ ...identity, status: "rolling_back", fromStatus: sm.getState().status });
      return ok(sm.transition({ ...identity, status: "rolled_back", cleanupWarnings: [] }));
    },
  };

  const testUnit = buildTestTsProjectUnit(TSCONFIG);
  const doctor: WorkspaceDoctorReport = {
    descriptor: {
      workspaceId: "ws_m11",
      name: "demo",
      projects: [testUnit],
      unmanagedPaths: [],
      tsconfigPath: TSCONFIG,
      revision: { kind: "git", value: BASE_SHA, dirty: false, gitScope: "repo-root" },
      submodulePaths: opts.submodulePaths ?? [],
    },
    status: "healthy",
    checks: [],
  };

  const emptyUnknowns: UnknownScanReport = {
    items: [],
    summary: {
      total: 0,
      bySeverity: { blocking: 0, warning: 0, info: 0 },
      byCategory: {
        dynamic_import: 0,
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
    limitations: [],
  };
  const emptyDiags: TypeDiagnosticsReport = {
    languageId: TYPESCRIPT_LANGUAGE_ID,
    projectId: testUnit.projectId,
    analyzer: { name: "typescript", version: "5.9.0" },
    diagnostics: [],
    summary: { total: 0, errorCount: 0, warningCount: 0, suggestionCount: 0, messageCount: 0 },
  };
  const emptyApi: PublicApiSnapshot = {
    schemaVersion: "3.0",
    identityVersion: "ts-identity-1.0",
    scopeFingerprint: "ts-scope-fp-1",
    languageId: TYPESCRIPT_LANGUAGE_ID,
    entryFiles: [SRC_FILE],
    scope: {
      projectId: testUnit.projectId,
      mode: "auto",
      logicalEntries: ["."],
      entryFiles: [SRC_FILE],
      buildConditionFingerprint: "explicit-entries",
    },
    coverage: { protectedCount: 0, limitations: [] },
    analyzer: { name: "typescript", version: "5.9.0" },
    configFingerprint: {
      hash: "h1",
      options: { strict: true },
    },
    exportCount: 0,
    exports: [],
  };

  const ports: ExecuteSafeRefactorPorts = {
    inspectWorkspace: async () => ok(doctor),
    openAnalysisSession: async () =>
      ok({
        scanUnknowns: async () => ok(emptyUnknowns),
        capturePublicApi: async () => ok(emptyApi),
        collectTypeDiagnostics: async () => ok(emptyDiags),
        captureArchitectureFitness: async () =>
          ok({
            cycleCount: 0,
            cycles: [],
            escapeHatches: [],
            fileComplexity: [],
          }),
        dispose: async () => {
          events.push("session.dispose");
        },
      }),
    planMoveSymbol: () => ok(plan),
    planRenameSymbol: () => {
      throw new Error("unused");
    },
    applyTransformPlan: () => {
      events.push("applyTransformPlan");
      return ok(receipt);
    },
    sandboxManager: {
      begin: async () => {
        events.push("sandbox.begin");
        return ok(tx);
      },
    },
    runVerificationPipeline: async () => {
      events.push("verify");
      return buildPassedReport();
    },
    evidenceStore,
    ...(opts.processRunner !== undefined ? { processRunner: opts.processRunner } : {}),
    generateEvidenceId: () => "evd_m11_01",
    now: () => new Date("2026-12-03T00:00:00.000Z"),
  };

  const baseInput: ExecuteSafeRefactorStepInput = {
    targetPath: WORKSPACE_ROOT,
    transform: { kind: "moveSymbol", symbolId: SYMBOL_ID, targetFile },
  };

  return { ports, baseInput, events, getCounts: () => ({ rollbackCalls, commitCalls }) };
}

describe("M11 workflow & runner unit tests", () => {
  it("blocks with SUBMODULE_BOUNDARY_UNSUPPORTED when any affected file falls inside workspace.submodulePaths", async () => {
    const harness = createFakeWorkflow({
      submodulePaths: [SUBMODULE_DIR],
      targetFile: SUBMODULE_TARGET,
    });

    const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);
    expect(outcome.status).toBe("blocked");
    if (outcome.status === "blocked") {
      expect(outcome.reason.code).toBe("SUBMODULE_BOUNDARY_UNSUPPORTED");
    }
    expect(harness.events).not.toContain("sandbox.begin");
  });

  it("executes explicit-install offline --ignore-scripts command in worktree before apply and verification", async () => {
    const capturedRequests: ControlledProcessRequest[] = [];
    const fakeRunner: ProcessRunnerPort = {
      run: async (req) => {
        capturedRequests.push(req);
        const result: ControlledProcessResult = {
          exitCode: 0,
          signal: null,
          stdout: "added 5 packages",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          outputTruncated: false,
          timedOut: false,
          aborted: false,
          terminationReason: "completed",
          durationMs: 12,
        };
        return ok(result);
      },
    };

    const harness = createFakeWorkflow({
      dependencyContext: {
        strategyKind: "explicit-install",
        envOverrides: {},
        tsTypeRoots: [],
        readonlyDependencyLookupRoots: [],
        installCommand: { command: "npm", args: ["ci", "--offline", "--ignore-scripts"] },
        limitations: [],
      },
      processRunner: fakeRunner,
    });

    const outcome = await executeSafeRefactorStep(harness.ports, {
      ...harness.baseInput,
      dependencyInstallTimeoutMs: 45_000,
    });

    expect(outcome.status).toBe("committed");
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]?.command).toBe("npm");
    expect(capturedRequests[0]?.args).toEqual(["ci", "--offline", "--ignore-scripts"]);
    expect(capturedRequests[0]?.cwd).toBe(WORKTREE_PATH);
    expect(capturedRequests[0]?.timeoutMs).toBe(45_000);
    expect(harness.events.indexOf("tx.markExecuting")).toBeLessThan(
      harness.events.indexOf("applyTransformPlan"),
    );
    expect(harness.getCounts()).toEqual({ rollbackCalls: 0, commitCalls: 1 });
  });

  it("returns WORKTREE_DEPENDENCY_INSTALL_FAILED and rolls back completely when install fails or times out", async () => {
    for (const mode of ["exit_non_zero", "timed_out"] as const) {
      const fakeRunner: ProcessRunnerPort = {
        run: async () =>
          ok({
            exitCode: mode === "exit_non_zero" ? 1 : null,
            signal: mode === "timed_out" ? "SIGKILL" : null,
            stdout: "",
            stderr: mode === "exit_non_zero" ? "npm ERR! missing cache" : "",
            stdoutTruncated: false,
            stderrTruncated: false,
            outputTruncated: false,
            timedOut: mode === "timed_out",
            aborted: false,
            terminationReason: mode === "timed_out" ? "timed_out" : "completed",
            durationMs: 100,
          }),
      };

      const harness = createFakeWorkflow({
        dependencyContext: {
          strategyKind: "explicit-install",
          envOverrides: {},
          tsTypeRoots: [],
          readonlyDependencyLookupRoots: [],
          installCommand: {
            command: "pnpm",
            args: ["install", "--frozen-lockfile", "--offline", "--ignore-scripts"],
          },
          limitations: [],
        },
        processRunner: fakeRunner,
      });

      const outcome = await executeSafeRefactorStep(harness.ports, harness.baseInput);
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("WORKTREE_DEPENDENCY_INSTALL_FAILED");
      }
      expect(harness.events).not.toContain("applyTransformPlan");
      expect(harness.getCounts()).toEqual({ rollbackCalls: 1, commitCalls: 0 });
    }
  });

  it("never falls back to shell on Windows for pnpm/yarn when no native .exe binary is available", () => {
    const pnpmResult = resolveSafePackageManagerCommand(
      "pnpm",
      ["install", "--frozen-lockfile", "--offline", "--ignore-scripts"],
      "win32",
      process.execPath,
      { PATH: "" },
    );
    expect(pnpmResult.ok).toBe(false);
    if (!pnpmResult.ok) {
      expect(pnpmResult.error.code).toBe("SPAWN_FAILED");
    }

    const yarnResult = resolveSafePackageManagerCommand(
      "yarn",
      ["install", "--immutable", "--offline", "--ignore-scripts"],
      "win32",
      process.execPath,
      { PATH: "" },
    );
    expect(yarnResult.ok).toBe(false);
  });

  it("validates CLI and MCP explicit-install dependencyStrategy contracts without allowing silent authorization bypass", async () => {
    const mcpParsed = applySafeRefactorArgsSchema.safeParse({
      workspacePath: "/repo",
      operation: "moveSymbol",
      symbolId: SYMBOL_ID,
      targetFile: "src/b.ts",
      dependencyStrategy: {
        kind: "explicit-install",
        packageManager: "npm",
      },
    });
    expect(mcpParsed.success).toBe(true);
    if (mcpParsed.success) {
      expect(mcpParsed.data.dependencyStrategy?.authorization).toBeUndefined();
    }

    let stderr = "";
    const io: CliIo = {
      writeStdout: () => {},
      writeStderr: (text) => {
        stderr += text;
      },
    };
    const fakeApp: CliApplication = {
      doctorWorkspace: async () => {
        throw new Error("unused");
      },
      discoverWorkspace: async () => {
        throw new Error("unused");
      },
      analyzeWorkspace: async () => {
        throw new Error("unused");
      },
      assessArchitecture: async () => {
        throw new Error("unused");
      },
      planRefactor: async () => {
        throw new Error("unused");
      },
      getRefactorSlice: async () => {
        throw new Error("unused");
      },
      verifyWorkspace: async () => {
        throw new Error("unused");
      },
      executeSafeRefactorStep: async () => {
        throw new Error("should not reach executeSafeRefactorStep");
      },
      getEvidence: async () => {
        throw new Error("unused");
      },
      listEvidenceSummaries: async () => {
        throw new Error("unused");
      },
      sandboxStatus: async () => {
        throw new Error("unused");
      },
      sandboxRecover: async () => {
        throw new Error("unused");
      },
      safeRollback: async () => {
        throw new Error("unused");
      },
      readPatchFingerprint: () => {
        throw new Error("unused");
      },
      setupClient: () => {
        throw new Error("unused");
      },
    };
    const code = await runCli(
      [
        "node",
        "fasc",
        "refactor",
        "move",
        "/repo",
        "--symbol",
        SYMBOL_ID,
        "--to",
        "src/b.ts",
        "--dependency-strategy",
        "explicit-install",
      ],
      fakeApp,
      io,
    );
    expect(code).toBe(2);
    expect(stderr).toContain("--package-manager");
  });
});
