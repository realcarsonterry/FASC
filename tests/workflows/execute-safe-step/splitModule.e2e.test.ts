import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { formatSafeRefactorOutcomeText } from "../../../src/adapters/cli/refactorFormatter.js";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/server.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import type { ExecutionAuthorization } from "../../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import type { SymbolId } from "../../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import type { SafeRefactorOutcome } from "../../../src/workflows/execute-safe-step/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
});

const EXEC_AUTH: ExecutionAuthorization = {
  granted: true,
  grantedBy: "e2e-test-14b",
  scope: "project_test_execution",
  reason: "Verify behavior tests during split_module composite refactoring",
};

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid path: ${raw}`);
  return res.value;
}

function sym(raw: string): SymbolId {
  return raw as SymbolId;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function assertNoOrphanWorktrees(repoDir: string, managedTempRoot: string): void {
  const porcelain = git(repoDir, ["worktree", "list", "--porcelain"]);
  const entries = porcelain.split(/\r?\n/).filter((line) => line.startsWith("worktree "));
  expect(entries).toHaveLength(1);
  if (fs.existsSync(managedTempRoot)) {
    const leftovers = fs
      .readdirSync(managedTempRoot)
      .filter((name) => name.includes("worktree") || name.startsWith("wt-"));
    expect(leftovers).toEqual([]);
  }
}

function snapshotRepo(rootDir: string): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else map.set(path.relative(rootDir, abs), fs.readFileSync(abs));
    }
  };
  walk(rootDir);
  return map;
}

const INDEX_SOURCE = [
  "export { calculateInvoice, formatShipmentLabel } from './billing/monolith.ts';",
  "export { dispatchShipment } from './shipping/dispatcher.ts';",
  "",
].join("\n");

const BILLING_MONOLITH_SOURCE = [
  "import { dispatchShipment, estimateTransitDays } from '../shipping/dispatcher.ts';",
  "",
  "function normalizeCarrierCode(raw: string): string {",
  "  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');",
  "}",
  "",
  "export function formatShipmentLabel(carrier: string, weightKg: number): string {",
  "  const code = normalizeCarrierCode(carrier);",
  "  const rounded = Math.ceil(weightKg * 10) / 10;",
  "  return `${code}-${rounded.toFixed(1)}KG`;",
  "}",
  "",
  "export function computeHandlingFee(weightKg: number): number {",
  "  return weightKg > 2 ? 5 : 2;",
  "}",
  "",
  "function resolveTaxRate(region: 'US' | 'EU'): number {",
  "  return region === 'EU' ? 0.2 : 0.08;",
  "}",
  "",
  "export function calculateInvoice(",
  "  region: 'US' | 'EU',",
  "  amount: number,",
  "  carrier: string,",
  "): { readonly total: number; readonly dispatchId: string; readonly transitDays: number } {",
  "  const rate = resolveTaxRate(region);",
  "  const weight = Math.max(1, amount / 50);",
  "  const total = Math.round((amount + computeHandlingFee(weight)) * (1 + rate) * 100) / 100;",
  "  const dispatchId = dispatchShipment(carrier, weight);",
  "  const transitDays = estimateTransitDays(region);",
  "  return { total, dispatchId, transitDays };",
  "}",
  "",
].join("\n");

const SHIPPING_DISPATCHER_SOURCE = [
  "import { formatShipmentLabel } from '../billing/monolith.ts';",
  "",
  "export function estimateTransitDays(region: 'US' | 'EU'): number {",
  "  return region === 'EU' ? 5 : 2;",
  "}",
  "",
  "export function dispatchShipment(carrier: string, weightKg: number): string {",
  "  const label = formatShipmentLabel(carrier, weightKg);",
  "  return `DISP:${label}`;",
  "}",
  "",
].join("\n");

const BEHAVIOR_TEST_SCRIPT = [
  "import assert from 'node:assert/strict';",
  "import { calculateInvoice, dispatchShipment, formatShipmentLabel } from '../src/index.ts';",
  "",
  "assert.equal(formatShipmentLabel(' dhl-exp ', 2.34), 'DHLEXP-2.4KG');",
  "assert.equal(dispatchShipment('ups', 1.0), 'DISP:UPS-1.0KG');",
  "assert.deepEqual(calculateInvoice('EU', 100, 'fedex'), { total: 122.4, dispatchId: 'DISP:FEDEX-2.0KG', transitDays: 5 });",
  "assert.deepEqual(calculateInvoice('US', 25, 'usps'), { total: 29.16, dispatchId: 'DISP:USPS-1.0KG', transitDays: 2 });",
  "",
].join("\n");

function createCyclicMonolithRepo(extraFiles?: Readonly<Record<string, string>>): {
  readonly baseDir: string;
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m33-14b-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const managedTempRoot = path.join(baseDir, "sandbox-temp");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const files: Record<string, string> = {
    "package.json": JSON.stringify(
      {
        name: "m33-14b-split-fixture",
        version: "1.0.0",
        type: "module",
        exports: { ".": "./src/index.ts" },
        scripts: { test: "node --experimental-strip-types test/behavior.test.mjs" },
      },
      null,
      2,
    ),
    "tsconfig.json": JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowImportingTsExtensions: true,
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      },
      null,
      2,
    ),
    "src/index.ts": INDEX_SOURCE,
    "src/billing/monolith.ts": BILLING_MONOLITH_SOURCE,
    "src/shipping/dispatcher.ts": SHIPPING_DISPATCHER_SOURCE,
    "test/behavior.test.mjs": BEHAVIOR_TEST_SCRIPT,
    ...extraFiles,
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "FASC 14B Bot"]);
  git(repoDir, ["config", "user.email", "14b@example.com"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "initial cyclic monolith"]);
  return { baseDir, repoDir, managedTempRoot, initialSha: git(repoDir, ["rev-parse", "HEAD"]) };
}

function extractMcpText(result: unknown): string {
  if (typeof result !== "object" || result === null || !("content" in result)) return "";
  const { content } = result as { readonly content?: unknown };
  if (!Array.isArray(content)) return "";
  return content
    .map((item) =>
      typeof item === "object" && item !== null && "text" in item && typeof item.text === "string"
        ? item.text
        : "",
    )
    .join("");
}

function assertRolledBackReason(outcome: SafeRefactorOutcome, expectedCode: string): void {
  expect(outcome.status).toBe("rolled_back");
  if (outcome.status === "rolled_back") {
    expect(outcome.reason.code).toBe(expectedCode);
  }
}

function assertRolledBackFitnessReason(outcome: SafeRefactorOutcome, expectedCode: string): void {
  expect(outcome.status).toBe("rolled_back");
  if (outcome.status === "rolled_back") {
    const fitnessGate = outcome.gateReport?.gates.find((g) => g.gateId === "architecture_fitness");
    expect(fitnessGate?.status).toBe("failed");
    expect(fitnessGate?.reasonCode).toBe(expectedCode);
  }
}

function assertCommittedCycleGoalOutcome(
  outcome: SafeRefactorOutcome,
  expectedBaseline: number,
  expectedCandidate: number,
): void {
  expect(outcome.status).toBe("committed");
  if (outcome.status !== "committed") return;
  expect(outcome.gateReport.decision).toBe("safe_to_commit");
  const testGate = outcome.gateReport.gates.find((g) => g.gateId === "project_tests");
  const apiGate = outcome.gateReport.gates.find((g) => g.gateId === "public_api");
  const fitnessGate = outcome.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
  expect(testGate?.status).toBe("passed");
  expect(apiGate?.status).toBe("passed");
  expect(fitnessGate?.status).toBe("passed");
  if (fitnessGate?.details.kind === "architecture_fitness") {
    expect(fitnessGate.details.baselineCycleCount).toBe(expectedBaseline);
    expect(fitnessGate.details.candidateCycleCount).toBe(expectedCandidate);
    expect(fitnessGate.details.structuralGoalEvaluation?.met).toBe(true);
    expect(fitnessGate.details.structuralGoalEvaluation?.goal.baseline).toBe(expectedBaseline);
    expect(fitnessGate.details.structuralGoalEvaluation?.candidateValue).toBe(expectedCandidate);
    expect(fitnessGate.details.structuralGoalEvaluation?.delta).toBe(expectedCandidate - expectedBaseline);
  }
}

describe("Task 14B E2E: split_module workflow, structural graph verification, and CLI/MCP entries", () => {
  it("discovers clusters/closure via read-only slice then atomically breaks a real cycle via compositeChangeset(split_module) while preserving public API and tests", async () => {
    const { repoDir, managedTempRoot, initialSha } = createCyclicMonolithRepo();
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const labelSym = sym("sym:v1|src/billing/monolith.ts|function|formatShipmentLabel");
    const monolithFp = computeContentFingerprint(BILLING_MONOLITH_SOURCE);

    try {
      // 1) Read-only slice analysis identifies clusters, cycle cut, and exclusive private closure with 0 writes
      const beforeDisk = snapshotRepo(repoDir);
      const sliceRes = await app.getRefactorSlice({
        targetPath: repoDir,
        file: wp("src/billing/monolith.ts"),
      });
      expect(sliceRes.ok).toBe(true);
      if (!sliceRes.ok) return;

      const { advice } = sliceRes.value.slice;
      expect(advice.cohesiveClusters.length).toBeGreaterThanOrEqual(2);
      expect(advice.cycleBreakHints).toHaveLength(1);
      expect(advice.cycleBreakHints[0]?.symbolsToExtract).toContain("formatShipmentLabel");
      const labelCandidate = advice.closureCandidates?.find((c) => c.symbolId === labelSym);
      expect(labelCandidate?.exclusivePrivateClosureNames).toEqual(["normalizeCarrierCode"]);
      expect(labelCandidate?.sharedPrivateDependencies).toEqual([]);
      expect(labelCandidate?.mutableStateDependencies).toEqual([]);
      expect(labelCandidate?.riskSignals).toContain("participates_in_cycle");
      expect(snapshotRepo(repoDir)).toEqual(beforeDisk);

      // 2) Single compositeChangeset(intent:"split_module") moves symbol + private closure AND keeps monolith re-export compat
      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          structuralGoal: {
            intent: "split_module",
            target: labelSym,
            metric: "cycle_count",
            reportedBaseline: 99,
          },
          steps: [
            {
              stepId: "extract-label-module",
              transform: {
                kind: "moveSymbol",
                symbolId: labelSym,
                targetFile: "src/billing/shipmentLabel.ts",
                preserveReExport: false,
                closure: { includePrivateDependencies: true, maxSymbols: 5 },
              },
            },
            {
              stepId: "preserve-monolith-reexport",
              dependsOn: ["extract-label-module"],
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [
                  {
                    kind: "edit_hunks",
                    path: "src/billing/monolith.ts",
                    expectedBeforeFingerprint: monolithFp,
                    hunks: [
                      {
                        oldText: "import { dispatchShipment, estimateTransitDays } from '../shipping/dispatcher.ts';",
                        newText:
                          "import { dispatchShipment, estimateTransitDays } from '../shipping/dispatcher.ts';\nexport { formatShipmentLabel } from './shipmentLabel.ts';",
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      });

      assertCommittedCycleGoalOutcome(outcome, 1, 0);

      // Single atomic commit, 0 orphan worktrees, 0 static cycles after commit, public entry & monolith compat preserved
      expect(git(repoDir, ["rev-list", "--count", `${initialSha}..HEAD`])).toBe("1");
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
      const afterAnalysis = await app.analyzeWorkspace({ targetPath: repoDir });
      expect(afterAnalysis.ok).toBe(true);
      if (afterAnalysis.ok) {
        expect(afterAnalysis.value.dependencyGraph.cycles).toHaveLength(0);
      }
      expect(fs.existsSync(path.join(repoDir, "src/billing/shipmentLabel.ts"))).toBe(true);
      expect(fs.readFileSync(path.join(repoDir, "src/billing/monolith.ts"), "utf8")).toContain(
        "export { formatShipmentLabel } from './shipmentLabel.ts';",
      );
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("executes split_module via CLI `refactor composite --plan-file` with real cross_boundary_edges reduction and rejects invalid plans", async () => {
    const { baseDir, repoDir, managedTempRoot, initialSha } = createCyclicMonolithRepo();
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const labelSym = sym("sym:v1|src/billing/monolith.ts|function|formatShipmentLabel");
    const beforeDisk = snapshotRepo(repoDir);

    const run = async (argv: readonly string[]) => {
      let stdout = "";
      let stderr = "";
      const code = await runCli(["node", "fasc", ...argv], app, {
        writeStdout: (chunk) => {
          stdout += chunk;
        },
        writeStderr: (chunk) => {
          stderr += chunk;
        },
      });
      return { code, stdout, stderr };
    };

    try {
      // 1) Invalid plan file rejected with usage error & zero writes
      const badPlanPath = path.join(baseDir, "bad-plan.json");
      fs.writeFileSync(badPlanPath, JSON.stringify({ intent: "split_module", steps: [] }), "utf8");
      const badRes = await run(["refactor", "composite", repoDir, "--plan-file", badPlanPath]);
      expect(badRes.code).toBe(2);
      expect(badRes.stderr).toContain("INVALID_ARGUMENTS");
      expect(snapshotRepo(repoDir)).toEqual(beforeDisk);

      // 2) Valid split_module plan moving shipping-label cluster into src/shipping/shipmentLabel.ts reduces cross_boundary_edges (3 -> 2)
      const planPath = path.join(baseDir, "split-plan.json");
      fs.writeFileSync(
        planPath,
        JSON.stringify(
          {
            intent: "split_module",
            structuralGoal: {
              intent: "split_module",
              target: labelSym,
              metric: "cross_boundary_edges",
              affectedModules: ["src/billing"],
              reportedBaseline: 50,
            },
            steps: [
              {
                stepId: "move-label-to-shipping",
                transform: {
                  kind: "moveSymbol",
                  symbolId: labelSym,
                  targetFile: "src/shipping/shipmentLabel.ts",
                  preserveReExport: false,
                  closure: { includePrivateDependencies: true, maxSymbols: 5 },
                },
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );

      const cliRes = await run([
        "refactor",
        "composite",
        repoDir,
        "--plan-file",
        planPath,
        "--allow-exec",
        "--json",
      ]);
      expect(cliRes.code, cliRes.stderr || cliRes.stdout).toBe(0);
      const outcome = JSON.parse(cliRes.stdout) as SafeRefactorOutcome;
      expect(outcome.status).toBe("committed");
      if (outcome.status === "committed") {
        const fitnessGate = outcome.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
        expect(fitnessGate?.status).toBe("passed");
        if (fitnessGate?.details.kind === "architecture_fitness") {
          expect(fitnessGate.details.structuralGoalEvaluation?.met).toBe(true);
          expect(fitnessGate.details.structuralGoalEvaluation?.goal.baseline).toBe(3);
          expect(fitnessGate.details.structuralGoalEvaluation?.candidateValue).toBe(2);
          expect(fitnessGate.details.structuralGoalEvaluation?.delta).toBe(-1);
        }
        const formatted = formatSafeRefactorOutcomeText(outcome);
        expect(formatted).toContain("StructuralGoal [split_module/cross_boundary_edges]: met=true");
      }
      expect(git(repoDir, ["rev-list", "--count", `${initialSha}..HEAD`])).toBe("1");
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("executes split_module via MCP apply_safe_refactor_step (keeping 16 tools) and reports validation errors cleanly", async () => {
    const { repoDir, managedTempRoot, initialSha } = createCyclicMonolithRepo();
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const serverHandle = createMcpServerInstance(app, { maxCacheEntries: 16 });
    const client = new Client({ name: "mcp-14b-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const labelSym = sym("sym:v1|src/billing/monolith.ts|function|formatShipmentLabel");

    await Promise.all([serverHandle.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const listed = await client.listTools();
      expect(listed.tools).toHaveLength(16);

      // 1) Invalid MCP call: compositeChangeset operation missing payload
      const invalidCall = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "compositeChangeset",
        },
      });
      expect(invalidCall.isError).toBe(true);
      expect(extractMcpText(invalidCall)).toContain("compositeChangeset");

      // 2) Valid MCP compositeChangeset(split_module) commits atomically with cycle_count 1 -> 0
      const validCall = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "compositeChangeset",
          allowProjectTestExecution: true,
          testExecutionReason: "Verify split_module via MCP",
          compositeChangeset: {
            intent: "split_module",
            structuralGoal: {
              intent: "split_module",
              target: labelSym,
              metric: "cycle_count",
            },
            steps: [
              {
                stepId: "split-label",
                transform: {
                  kind: "moveSymbol",
                  symbolId: labelSym,
                  targetFile: "src/billing/shipmentLabel.ts",
                  preserveReExport: false,
                  closure: { includePrivateDependencies: true, maxSymbols: 5 },
                },
              },
            ],
          },
        },
      });
      expect(validCall.isError, extractMcpText(validCall)).not.toBe(true);
      const outcome = JSON.parse(extractMcpText(validCall)) as SafeRefactorOutcome;
      expect(outcome.status).toBe("committed");
      expect(git(repoDir, ["rev-list", "--count", `${initialSha}..HEAD`])).toBe("1");
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await client.close();
      await serverHandle.shutdown();
      await app.dispose();
    }
  }, 60_000);

  it("rejects cycle introduction, shared private/mutable state, no-op rename/relocation, and step-N failure with full rollback and zero residue", async () => {
    const sharedStateFile = [
      "let callCounter = 0;",
      "function sharedFmt(v: string): string { return v.trim(); }",
      "export function formatAlpha(v: string): string { return `A:${sharedFmt(v)}`; }",
      "export function formatBeta(v: string): string { return `B:${sharedFmt(v)}`; }",
      "export function nextTick(label: string): string { callCounter += 1; return `${label}#${callCounter}`; }",
      "export function helperBase(x: number): number { return x + 1; }",
      "export function entryDependsOnBase(x: number): number { return helperBase(x) * 2; }",
      "",
    ].join("\n");

    const { repoDir, managedTempRoot, initialSha } = createCyclicMonolithRepo({
      "src/billing/coupled.ts": sharedStateFile,
    });
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const beforeAll = snapshotRepo(repoDir);
    const labelSym = sym("sym:v1|src/billing/monolith.ts|function|formatShipmentLabel");
    const monolithFp = computeContentFingerprint(BILLING_MONOLITH_SOURCE);

    try {
      // 1) Introducing a new cycle via native moveSymbol (preserveReExport creates coupled.ts <-> extracted.ts)
      const cycleIntro = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          steps: [
            {
              stepId: "introduce-cycle",
              transform: {
                kind: "moveSymbol",
                symbolId: "sym:v1|src/billing/coupled.ts|function|entryDependsOnBase",
                targetFile: "src/billing/cycleTarget.ts",
                preserveReExport: true,
              },
            },
          ],
        },
      });
      assertRolledBackReason(cycleIntro, "CYCLE_INTRODUCED");

      // 2) Shared private dependency blocked (SHARED_PRIVATE_DEPENDENCY)
      const sharedDep = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          steps: [
            {
              stepId: "move-shared-private",
              transform: {
                kind: "moveSymbol",
                symbolId: "sym:v1|src/billing/coupled.ts|function|formatAlpha",
                targetFile: "src/billing/alpha.ts",
                preserveReExport: true,
                closure: { includePrivateDependencies: true, maxSymbols: 5 },
              },
            },
          ],
        },
      });
      assertRolledBackReason(sharedDep, "SHARED_PRIVATE_DEPENDENCY");

      // 3) Mutable module state blocked (MODULE_MUTABLE_STATE_BLOCKED)
      const mutableState = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          steps: [
            {
              stepId: "move-mutable-state",
              transform: {
                kind: "moveSymbol",
                symbolId: "sym:v1|src/billing/coupled.ts|function|nextTick",
                targetFile: "src/billing/ticks.ts",
                preserveReExport: true,
                closure: { includePrivateDependencies: true, maxSymbols: 5 },
              },
            },
          ],
        },
      });
      assertRolledBackReason(mutableState, "MODULE_MUTABLE_STATE_BLOCKED");

      // 4) Pure symbol rename without eliminating cycle -> STRUCTURAL_GOAL_UNMET rollback
      const pureRename = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          structuralGoal: {
            intent: "split_module",
            target: sym("sym:v1|src/billing/monolith.ts|function|computeHandlingFee"),
            metric: "cycle_count",
          },
          steps: [
            {
              stepId: "rename-only",
              transform: {
                kind: "renameSymbol",
                symbolId: "sym:v1|src/billing/monolith.ts|function|computeHandlingFee",
                newName: "calcHandlingFee",
              },
            },
          ],
        },
      });
      assertRolledBackFitnessReason(pureRename, "STRUCTURAL_GOAL_UNMET");

      // 5) Pure relocation keeping cycle & cross-boundary edges unchanged -> STRUCTURAL_GOAL_UNMET rollback
      const pureRelocCycle = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          structuralGoal: {
            intent: "split_module",
            target: labelSym,
            metric: "cycle_count",
          },
          steps: [
            {
              stepId: "relocate-with-reexport-only",
              transform: {
                kind: "moveSymbol",
                symbolId: labelSym,
                targetFile: "src/billing/relocatedLabel.ts",
                preserveReExport: true,
                closure: { includePrivateDependencies: true, maxSymbols: 5 },
              },
            },
          ],
        },
      });
      assertRolledBackFitnessReason(pureRelocCycle, "STRUCTURAL_GOAL_UNMET");

      // 6) Pure relocation within same boundary without reducing cross_boundary_edges -> STRUCTURAL_GOAL_UNMET rollback
      const pureRelocBoundary = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          structuralGoal: {
            intent: "split_module",
            target: labelSym,
            metric: "cross_boundary_edges",
            affectedModules: [wp("src/billing")],
          },
          steps: [
            {
              stepId: "move-within-same-boundary",
              transform: {
                kind: "moveSymbol",
                symbolId: labelSym,
                targetFile: "src/billing/sameBoundaryLabel.ts",
                preserveReExport: false,
                closure: { includePrivateDependencies: true, maxSymbols: 5 },
              },
            },
          ],
        },
      });
      assertRolledBackFitnessReason(pureRelocBoundary, "STRUCTURAL_GOAL_UNMET");

      // 6) Step-2 failure after Step-1 mutates worktree -> complete rollback, 0 main repo residue
      const step2Failure = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          steps: [
            {
              stepId: "step1-valid-move",
              transform: {
                kind: "moveSymbol",
                symbolId: labelSym,
                targetFile: "src/billing/shipmentLabel.ts",
                preserveReExport: false,
                closure: { includePrivateDependencies: true, maxSymbols: 5 },
              },
            },
            {
              stepId: "step2-broken-patch",
              dependsOn: ["step1-valid-move"],
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [
                  {
                    kind: "replace_full",
                    path: "src/billing/monolith.ts",
                    expectedBeforeFingerprint: monolithFp,
                    content: "export function broken( { {\n",
                  },
                ],
              },
            },
          ],
        },
      });
      expect(step2Failure.status).toBe("rolled_back");

      // Main repo is byte-for-byte untouched across all 6 negative executions, HEAD unchanged, 0 orphan worktrees
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeAll);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 180_000);
});
