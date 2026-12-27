import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/server.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import type { ExecutionAuthorization } from "../../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import type { SymbolId } from "../../../src/shared/symbolId.js";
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
  grantedBy: "e2e-test-14c",
  scope: "project_test_execution",
  reason: "Verify behavior tests during lock_behavior and decouple_class refactoring",
};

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

const BILLING_TYPES_SOURCE = [
  "export interface OrderInput {",
  "  readonly id: string;",
  "  readonly subtotal: number;",
  "  readonly tier: 'bronze' | 'silver' | 'gold' | 'vip';",
  "  readonly region: 'US' | 'EU' | 'JP' | 'APAC';",
  "  readonly isHoliday: boolean;",
  "  readonly coupon: string | null;",
  "  readonly expressShipping: boolean;",
  "}",
  "",
  "export interface PricingBreakdown {",
  "  readonly subtotal: number;",
  "  readonly discount: number;",
  "  readonly tax: number;",
  "  readonly shipping: number;",
  "  readonly total: number;",
  "}",
  "",
  "export interface RecordedInvoice {",
  "  readonly orderId: string;",
  "  readonly currency: string;",
  "  readonly breakdown: PricingBreakdown;",
  "}",
  "",
].join("\n");

// Complex business God Class fixture:
// - High cyclomatic complexity stateless calculation inside evaluatePricing (baseline maxComplexity = 14)
// - Stateful instance fields (`currency`, `ledger`) used by recordInvoice / getLedger / getCurrency
// - Preserved JSDoc & inline comments with single-quote + semicolon style
const ORDER_BILLING_ENGINE_SOURCE = [
  "// Billing domain core engine — preserve style and comments",
  "import type { OrderInput, PricingBreakdown, RecordedInvoice } from './types.ts';",
  "",
  "/** Business billing engine combining stateful ledger with stateless pricing rules. */",
  "export class OrderBillingEngine {",
  "  private readonly currency: string;",
  "  private readonly ledger: RecordedInvoice[] = [];",
  "",
  "  constructor(currency: string) {",
  "    this.currency = currency;",
  "  }",
  "",
  "  /** Stateless multi-branch pricing calculation — public contract must stay intact. */",
  "  public evaluatePricing(order: OrderInput): PricingBreakdown {",
  "    let discount = 0;",
  "",
  "    // Tier & campaign discount calculation (stateless pure logic)",
  "    if (order.tier === 'vip') {",
  "      discount += order.subtotal >= 500 ? order.subtotal * 0.25 : order.subtotal * 0.2;",
  "    } else if (order.tier === 'gold') {",
  "      discount += order.subtotal >= 300 ? order.subtotal * 0.15 : order.subtotal * 0.1;",
  "    } else if (order.tier === 'silver') {",
  "      discount += order.subtotal * 0.05;",
  "    }",
  "    if (order.isHoliday && order.subtotal >= 100) {",
  "      discount += 15;",
  "    }",
  "    if (order.coupon === 'SAVE10') {",
  "      discount += 10;",
  "    } else if (order.coupon === 'HALF' && order.subtotal <= 50) {",
  "      discount += order.subtotal * 0.5;",
  "    }",
  "",
  "    const netAmount = Math.max(0, order.subtotal - discount);",
  "    let taxRate = 0.08;",
  "    if (order.region === 'EU') {",
  "      taxRate = 0.2;",
  "    } else if (order.region === 'JP') {",
  "      taxRate = 0.1;",
  "    } else if (order.region === 'APAC') {",
  "      taxRate = 0.12;",
  "    }",
  "    const tax = Math.round(netAmount * taxRate * 100) / 100;",
  "    const shipping = order.expressShipping ? 20 : netAmount >= 150 ? 0 : 8;",
  "    const total = Math.round((netAmount + tax + shipping) * 100) / 100;",
  "    return { subtotal: order.subtotal, discount: Math.round(discount * 100) / 100, tax, shipping, total };",
  "  }",
  "",
  "  /** Stateful method writing instance ledger — must NOT be extracted as stateless. */",
  "  public recordInvoice(order: OrderInput): RecordedInvoice {",
  "    const breakdown = this.evaluatePricing(order);",
  "    const entry: RecordedInvoice = { orderId: order.id, currency: this.currency, breakdown };",
  "    this.ledger.push(entry);",
  "    return entry;",
  "  }",
  "",
  "  public getLedger(): readonly RecordedInvoice[] {",
  "    return this.ledger;",
  "  }",
  "",
  "  public getCurrency(): string {",
  "    return this.currency;",
  "  }",
  "}",
  "",
].join("\n");

const CHECKOUT_SERVICE_SOURCE = [
  "import { OrderBillingEngine } from '../billing/orderBillingEngine.ts';",
  "import type { OrderInput, RecordedInvoice } from '../billing/types.ts';",
  "",
  "export class CheckoutService {",
  "  private readonly engine: OrderBillingEngine;",
  "",
  "  constructor(currency: string) {",
  "    this.engine = new OrderBillingEngine(currency);",
  "  }",
  "",
  "  public checkout(order: OrderInput): RecordedInvoice {",
  "    return this.engine.recordInvoice(order);",
  "  }",
  "",
  "  public countRecorded(): number {",
  "    return this.engine.getLedger().length;",
  "  }",
  "}",
  "",
].join("\n");

const INDEX_SOURCE = [
  "export { OrderBillingEngine } from './billing/orderBillingEngine.ts';",
  "export { CheckoutService } from './checkout/checkoutService.ts';",
  "export type { OrderInput, PricingBreakdown, RecordedInvoice } from './billing/types.ts';",
  "",
].join("\n");

const INITIAL_SMOKE_TEST = [
  "import assert from 'node:assert/strict';",
  "import { test } from 'node:test';",
  "import { OrderBillingEngine } from '../src/index.ts';",
  "",
  "test('currency smoke', () => {",
  "  const engine = new OrderBillingEngine('USD');",
  "  assert.equal(engine.getCurrency(), 'USD');",
  "});",
  "",
].join("\n");

const LOCKED_BEHAVIOR_TEST = [
  "import assert from 'node:assert/strict';",
  "import { test } from 'node:test';",
  "import { CheckoutService, OrderBillingEngine } from '../src/index.ts';",
  "",
  "const engine = new OrderBillingEngine('USD');",
  "test('pricing scenario 1', () => {",
  "  assert.deepEqual(",
  "    engine.evaluatePricing({",
  "      id: 'ord-1', subtotal: 600, tier: 'vip', region: 'US', isHoliday: true, coupon: 'SAVE10', expressShipping: false,",
  "    }),",
  "    { subtotal: 600, discount: 175, tax: 34, shipping: 0, total: 459 },",
  "  );",
  "});",
  "test('pricing scenario 2', () => {",
  "  assert.deepEqual(",
  "    engine.evaluatePricing({",
  "      id: 'ord-2', subtotal: 350, tier: 'gold', region: 'EU', isHoliday: false, coupon: null, expressShipping: true,",
  "    }),",
  "    { subtotal: 350, discount: 52.5, tax: 59.5, shipping: 20, total: 377 },",
  "  );",
  "});",
  "test('pricing scenario 3', () => {",
  "  assert.deepEqual(",
  "    engine.evaluatePricing({",
  "      id: 'ord-3', subtotal: 100, tier: 'silver', region: 'JP', isHoliday: true, coupon: null, expressShipping: false,",
  "    }),",
  "    { subtotal: 100, discount: 20, tax: 8, shipping: 8, total: 96 },",
  "  );",
  "});",
  "test('pricing scenario 4', () => {",
  "  assert.deepEqual(",
  "    engine.evaluatePricing({",
  "      id: 'ord-4', subtotal: 40, tier: 'bronze', region: 'APAC', isHoliday: false, coupon: 'HALF', expressShipping: false,",
  "    }),",
  "    { subtotal: 40, discount: 20, tax: 2.4, shipping: 8, total: 30.4 },",
  "  );",
  "});",
  "",
  "test('checkout records the invoice', () => {",
  "  const checkout = new CheckoutService('EUR');",
  "  const inv = checkout.checkout({",
  "    id: 'ord-5', subtotal: 200, tier: 'vip', region: 'EU', isHoliday: false, coupon: 'SAVE10', expressShipping: false,",
  "  });",
  "  assert.equal(inv.currency, 'EUR');",
  "  assert.equal(inv.breakdown.total, 180);",
  "  assert.equal(checkout.countRecorded(), 1);",
  "});",
  "",
].join("\n");

function createGodClassRepo(extraFiles?: Readonly<Record<string, string>>): {
  readonly baseDir: string;
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m33-14c-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const managedTempRoot = path.join(baseDir, "sandbox-temp");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const files: Record<string, string> = {
    "package.json": JSON.stringify(
      {
        name: "m33-14c-god-class-fixture",
        version: "1.0.0",
        type: "module",
        exports: { ".": "./src/index.ts" },
        scripts: { test: "node --experimental-strip-types --test --test-reporter=tap test/behavior.test.mjs" },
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
    "src/billing/types.ts": BILLING_TYPES_SOURCE,
    "src/billing/orderBillingEngine.ts": ORDER_BILLING_ENGINE_SOURCE,
    "src/checkout/checkoutService.ts": CHECKOUT_SERVICE_SOURCE,
    "test/behavior.test.mjs": INITIAL_SMOKE_TEST,
    ...extraFiles,
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "FASC 14C Bot"]);
  git(repoDir, ["config", "user.email", "14c@example.com"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "initial god class billing engine"]);
  return { baseDir, repoDir, managedTempRoot, initialSha: git(repoDir, ["rev-parse", "HEAD"]) };
}

function buildDecoupleClassCompositePlan() {
  return {
    kind: "compositeChangeset" as const,
    intent: "decouple_class" as const,
    steps: [
      {
        stepId: "extract-stateless-discount",
        transform: {
          kind: "extractFunction" as const,
          symbolId: "sym:v1|src/billing/orderBillingEngine.ts|class|OrderBillingEngine",
          methodName: "evaluatePricing",
          newFunctionName: "computeOrderDiscount",
          startLine: 18,
          endLine: 32,
        },
      },
      {
        stepId: "move-stateless-discount-module",
        dependsOn: ["extract-stateless-discount"],
        transform: {
          kind: "moveSymbol" as const,
          symbolId: "sym:v1|src/billing/orderBillingEngine.ts|function|computeOrderDiscount",
          targetFile: "src/billing/pricingPolicy.ts",
          preserveReExport: false,
        },
      },
    ],
    structuralGoal: {
      intent: "decouple_class" as const,
      target: sym("sym:v1|src/billing/orderBillingEngine.ts|class|OrderBillingEngine"),
      metric: "max_complexity" as const,
      extractedSymbols: [sym("sym:v1|src/billing/pricingPolicy.ts|function|computeOrderDiscount")],
    },
  };
}

function assertCommittedDecoupleOutcome(outcome: SafeRefactorOutcome): void {
  expect(outcome.status, JSON.stringify(outcome)).toBe("committed");
  if (outcome.status !== "committed") return;
  expect(outcome.gateReport.decision).toBe("safe_to_commit");
  const testGate = outcome.gateReport.gates.find((g) => g.gateId === "project_tests");
  const apiGate = outcome.gateReport.gates.find((g) => g.gateId === "public_api");
  const typeGate = outcome.gateReport.gates.find((g) => g.gateId === "typecheck");
  const fitnessGate = outcome.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
  expect(typeGate?.status).toBe("passed");
  expect(apiGate?.status).toBe("passed");
  expect(testGate?.status).toBe("passed");
  expect(testGate?.details).toMatchObject({ executionEvidence: { executedTests: 5, passedTests: 5, failedTests: 0 } });
  expect(fitnessGate?.status).toBe("passed");
  expect(fitnessGate?.details.kind).toBe("architecture_fitness");
  if (fitnessGate?.details.kind === "architecture_fitness") {
    expect(fitnessGate.details.cycleDelta).toBe(0);
    const ev = fitnessGate.details.structuralGoalEvaluation;
    expect(ev?.met).toBe(true);
    expect(ev?.comparable).toBe(true);
    expect(ev?.goal.intent).toBe("decouple_class");
    expect(ev?.goal.baseline).toBeGreaterThanOrEqual(12);
    expect(ev?.candidateValue).not.toBeNull();
    expect(ev!.candidateValue!).toBeLessThan(ev!.goal.baseline);
    expect(ev!.delta!).toBeLessThan(0);
  }
}

describe("Task 14C: decouple_class (stateless class decoupling) & Task 14 God Class E2E acceptance", () => {
  it("completes two-step lock_behavior -> decouple_class on complex God Class with complexity drop, zero caller/API break, and style fidelity", async () => {
    const { repoDir, managedTempRoot } = createGodClassRepo();
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const checkoutBefore = fs.readFileSync(path.join(repoDir, "src/checkout/checkoutService.ts"), "utf8");
    const indexBefore = fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8");

    try {
      // Transaction 1: independent lock_behavior transaction to lock comprehensive behavior tests first
      const testBeforeFp = computeContentFingerprint(
        fs.readFileSync(path.join(repoDir, "test/behavior.test.mjs"), "utf8"),
      );
      const lockOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "lock_behavior",
          intent: "add_characterization_tests",
          operations: [
            {
              kind: "replace_full",
              path: "test/behavior.test.mjs",
              expectedBeforeFingerprint: testBeforeFp,
              content: LOCKED_BEHAVIOR_TEST,
            },
          ],
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(lockOutcome.status, JSON.stringify(lockOutcome)).toBe("committed");
      if (lockOutcome.status !== "committed") throw new Error("Behavior lock did not commit");
      expect(lockOutcome.gateReport.gates.find(g => g.gateId === "project_tests")?.details)
        .toMatchObject({ executionEvidence: { executedTests: 5, passedTests: 5, failedTests: 0 } });

      // Transaction 2: independent decouple_class composite transaction extracting stateless discount logic
      const decoupleOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: buildDecoupleClassCompositePlan(),
        executionAuthorization: EXEC_AUTH,
      });
      assertCommittedDecoupleOutcome(decoupleOutcome);

      // Verify caller and public barrel are 100% untouched
      expect(fs.readFileSync(path.join(repoDir, "src/checkout/checkoutService.ts"), "utf8")).toBe(checkoutBefore);
      expect(fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8")).toBe(indexBefore);

      // Verify extracted module + style & comment fidelity
      const engineAfter = fs.readFileSync(path.join(repoDir, "src/billing/orderBillingEngine.ts"), "utf8");
      const policyAfter = fs.readFileSync(path.join(repoDir, "src/billing/pricingPolicy.ts"), "utf8");
      expect(engineAfter).toContain("// Billing domain core engine — preserve style and comments");
      expect(engineAfter).toContain("/** Stateless multi-branch pricing calculation — public contract must stay intact. */");
      expect(engineAfter).toContain("import { computeOrderDiscount } from './pricingPolicy.ts';");
      expect(engineAfter).toContain("discount = computeOrderDiscount(order, discount);");
      expect(engineAfter).toContain("this.ledger.push(entry);");
      expect(policyAfter).toContain("export function computeOrderDiscount(");
      expect(policyAfter).toContain("// Tier & campaign discount calculation (stateless pure logic)");

      // Directly run behavior test script on main repo to double-confirm runtime parity
      execFileSync(process.execPath, ["--experimental-strip-types", "--test", "--test-reporter=tap", "test/behavior.test.mjs"], {
        cwd: repoDir,
        stdio: ["ignore", "pipe", "pipe"],
      });
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 90_000);

  it("executes lock_behavior -> decouple_class through real CLI (refactor patch + composite)", async () => {
    const cliFixture = createGodClassRepo();
    const cliApp = createApplication({
      storageMode: "memory",
      sandboxOptions: { managedTempRoot: cliFixture.managedTempRoot },
    });
    try {
      const lockOpsPath = path.join(cliFixture.baseDir, "lock-ops.json");
      const testBeforeFp = computeContentFingerprint(
        fs.readFileSync(path.join(cliFixture.repoDir, "test/behavior.test.mjs"), "utf8"),
      );
      fs.writeFileSync(
        lockOpsPath,
        JSON.stringify({
          operations: [
            {
              kind: "replace_full",
              path: "test/behavior.test.mjs",
              expectedBeforeFingerprint: testBeforeFp,
              content: LOCKED_BEHAVIOR_TEST,
            },
          ],
        }),
        "utf8",
      );

      let cliOut = "";
      let cliErr = "";
      const lockCode = await runCli(
        [
          "node",
          "fasc",
          "refactor",
          "patch",
          cliFixture.repoDir,
          "--mode",
          "lock_behavior",
          "--intent",
          "add_characterization_tests",
          "--patch-file",
          lockOpsPath,
          "--allow-exec",
          "--json",
        ],
        cliApp,
        {
          writeStdout: (s) => {
            cliOut += s;
          },
          writeStderr: (s) => {
            cliErr += s;
          },
        },
      );
      expect(lockCode, cliErr || cliOut).toBe(0);
      expect((JSON.parse(cliOut) as SafeRefactorOutcome).status).toBe("committed");

      const planPath = path.join(cliFixture.baseDir, "decouple-plan.json");
      const plan = buildDecoupleClassCompositePlan();
      fs.writeFileSync(
        planPath,
        JSON.stringify({ intent: plan.intent, steps: plan.steps, structuralGoal: plan.structuralGoal }),
        "utf8",
      );

      cliOut = "";
      cliErr = "";
      const compCode = await runCli(
        [
          "node",
          "fasc",
          "refactor",
          "composite",
          cliFixture.repoDir,
          "--plan-file",
          planPath,
          "--allow-exec",
          "--json",
        ],
        cliApp,
        {
          writeStdout: (s) => {
            cliOut += s;
          },
          writeStderr: (s) => {
            cliErr += s;
          },
        },
      );
      expect(compCode, cliErr || cliOut).toBe(0);
      assertCommittedDecoupleOutcome(JSON.parse(cliOut) as SafeRefactorOutcome);
      assertNoOrphanWorktrees(cliFixture.repoDir, cliFixture.managedTempRoot);
    } finally {
      await cliApp.dispose();
    }
  }, 90_000);

  it("executes lock_behavior -> decouple_class through real MCP (apply_verified_patch + apply_safe_refactor_step, 16 tools)", async () => {
    const mcpFixture = createGodClassRepo();
    const mcpApp = createApplication({
      storageMode: "memory",
      sandboxOptions: { managedTempRoot: mcpFixture.managedTempRoot },
    });
    const serverHandle = createMcpServerInstance(mcpApp, { maxCacheEntries: 16 });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "14c-mcp-test", version: "1.0.0" });
    try {
      await Promise.all([serverHandle.connect(serverTransport), client.connect(clientTransport)]);

      const toolsList = await client.listTools();
      expect(toolsList.tools).toHaveLength(16);

      const testBeforeFp = computeContentFingerprint(
        fs.readFileSync(path.join(mcpFixture.repoDir, "test/behavior.test.mjs"), "utf8"),
      );
      const mcpLockRes = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: mcpFixture.repoDir,
          mode: "lock_behavior",
          intent: "add_characterization_tests",
          operations: [
            {
              kind: "replace_full",
              path: "test/behavior.test.mjs",
              expectedBeforeFingerprint: testBeforeFp,
              content: LOCKED_BEHAVIOR_TEST,
            },
          ],
          allowProjectTestExecution: true,
        },
      });
      expect((mcpLockRes as { isError?: boolean }).isError).not.toBe(true);
      expect((JSON.parse(extractMcpText(mcpLockRes)) as SafeRefactorOutcome).status).toBe("committed");

      const plan = buildDecoupleClassCompositePlan();
      const mcpDecoupleRes = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: mcpFixture.repoDir,
          operation: "compositeChangeset",
          compositeChangeset: {
            intent: plan.intent,
            steps: plan.steps,
            structuralGoal: plan.structuralGoal,
          },
          allowProjectTestExecution: true,
        },
      });
      expect((mcpDecoupleRes as { isError?: boolean }).isError, extractMcpText(mcpDecoupleRes)).not.toBe(true);
      assertCommittedDecoupleOutcome(JSON.parse(extractMcpText(mcpDecoupleRes)) as SafeRefactorOutcome);
      assertNoOrphanWorktrees(mcpFixture.repoDir, mcpFixture.managedTempRoot);
    } finally {
      await client.close();
      await serverHandle.shutdown();
      await mcpApp.dispose();
    }
  }, 90_000);

  it("rejects mixing lock_behavior/tests with decouple_class, rejects stateful/super/decorated/dynamic this[key] extractions, and restores repo cleanly", async () => {
    const unsafeExtraClass = [
      "function Tracked(_t: unknown, _k: string, _d: PropertyDescriptor): void {}",
      "",
      "class BaseEngine {",
      "  protected label(): string {",
      "    return 'BASE';",
      "  }",
      "}",
      "",
      "export class UnsafeBillingClass extends BaseEngine {",
      "  readonly region = 'US';",
      "",
      "  public fromSuper(code: string): string {",
      "    const tag = super.label();",
      "    return `${tag}:${code}`;",
      "  }",
      "",
      "  @Tracked",
      "  public decoratedCalc(x: number): number {",
      "    const y = x + 10;",
      "    return y;",
      "  }",
      "",
      "  public dynamicRead(field: 'region'): string {",
      "    const val = this[field];",
      "    return val;",
      "  }",
      "}",
      "",
    ].join("\n");

    const { repoDir, managedTempRoot, initialSha } = createGodClassRepo({
      "src/billing/unsafeClass.ts": unsafeExtraClass,
    });
    const beforeSnapshot = snapshotRepo(repoDir);
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const testBeforeFp = computeContentFingerprint(
      fs.readFileSync(path.join(repoDir, "test/behavior.test.mjs"), "utf8"),
    );

    try {
      // 1) Mixing lock_behavior into decouple_class compositeChangeset -> CHANGESET_CONFLICT (blocked pre-worktree)
      const mixedOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "compositeChangeset",
          intent: "decouple_class",
          steps: [
            {
              stepId: "lock-tests-mixed",
              transform: {
                kind: "verifiedPatch",
                mode: "lock_behavior",
                intent: "add_characterization_tests",
                operations: [
                  {
                    kind: "replace_full",
                    path: "test/behavior.test.mjs",
                    expectedBeforeFingerprint: testBeforeFp,
                    content: LOCKED_BEHAVIOR_TEST,
                  },
                ],
              },
            },
            buildDecoupleClassCompositePlan().steps[0]!,
          ],
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(mixedOutcome.status).toBe("blocked");
      if (mixedOutcome.status === "blocked") {
        expect(mixedOutcome.reason.code).toBe("CHANGESET_CONFLICT");
      }

      // 2) Stateful method reading/writing `this.ledger` / `this.currency` -> UNSAFE_CONTROL_FLOW rollback
      const statefulOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "compositeChangeset",
          intent: "decouple_class",
          steps: [
            {
              stepId: "extract-stateful",
              transform: {
                kind: "extractFunction",
                symbolId: "sym:v1|src/billing/orderBillingEngine.ts|class|OrderBillingEngine",
                methodName: "recordInvoice",
                newFunctionName: "doRecord",
                startLine: 51,
                endLine: 54,
              },
            },
          ],
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(statefulOutcome.status).toBe("rolled_back");
      if (statefulOutcome.status === "rolled_back") {
        expect(statefulOutcome.reason.code).toBe("UNSAFE_CONTROL_FLOW");
      }

      // 3) Method calling `super` -> UNSAFE_CONTROL_FLOW rollback
      const superOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "compositeChangeset",
          intent: "decouple_class",
          steps: [
            {
              stepId: "extract-super",
              transform: {
                kind: "extractFunction",
                symbolId: "sym:v1|src/billing/unsafeClass.ts|class|UnsafeBillingClass",
                methodName: "fromSuper",
                newFunctionName: "extractSuper",
                startLine: 13,
                endLine: 14,
              },
            },
          ],
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(superOutcome.status).toBe("rolled_back");
      if (superOutcome.status === "rolled_back") {
        expect(superOutcome.reason.code).toBe("UNSAFE_CONTROL_FLOW");
      }

      // 4) Decorated method -> UNSUPPORTED_DECORATOR rollback
      const decoratorOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "compositeChangeset",
          intent: "decouple_class",
          steps: [
            {
              stepId: "extract-decorated",
              transform: {
                kind: "extractFunction",
                symbolId: "sym:v1|src/billing/unsafeClass.ts|class|UnsafeBillingClass",
                methodName: "decoratedCalc",
                newFunctionName: "extractDecorated",
                startLine: 19,
                endLine: 20,
              },
            },
          ],
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(decoratorOutcome.status).toBe("rolled_back");
      if (decoratorOutcome.status === "rolled_back") {
        expect(decoratorOutcome.reason.code).toBe("UNSUPPORTED_DECORATOR");
      }

      // 5) Dynamic `this[field]` -> UNSAFE_DYNAMIC_USAGE rollback
      const dynamicThisOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "compositeChangeset",
          intent: "decouple_class",
          steps: [
            {
              stepId: "extract-dynamic-this",
              transform: {
                kind: "extractFunction",
                symbolId: "sym:v1|src/billing/unsafeClass.ts|class|UnsafeBillingClass",
                methodName: "dynamicRead",
                newFunctionName: "extractDynamicThis",
                startLine: 24,
                endLine: 25,
              },
            },
          ],
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(dynamicThisOutcome.status).toBe("rolled_back");
      if (dynamicThisOutcome.status === "rolled_back") {
        expect(dynamicThisOutcome.reason.code).toBe("UNSAFE_DYNAMIC_USAGE");
      }

      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeSnapshot);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 90_000);

  it("blocks pure class file relocation with STRUCTURAL_GOAL_UNMET, blocks broken public signature with PublicApiGate, and recovers cleanly from cancellation", async () => {
    const { repoDir, managedTempRoot, initialSha } = createGodClassRepo();
    const beforeSnapshot = snapshotRepo(repoDir);
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });

    try {
      // 1) Pure class relocation claiming decouple_class max_complexity reduction -> STRUCTURAL_GOAL_UNMET rollback
      const relocateOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "compositeChangeset",
          intent: "decouple_class",
          steps: [
            {
              stepId: "relocate-entire-class",
              transform: {
                kind: "moveSymbol",
                symbolId: "sym:v1|src/billing/orderBillingEngine.ts|class|OrderBillingEngine",
                targetFile: "src/billing/relocatedEngine.ts",
                preserveReExport: true,
                allowPlainClass: true,
              },
            },
          ],
          structuralGoal: {
            intent: "decouple_class",
            target: sym("sym:v1|src/billing/orderBillingEngine.ts|class|OrderBillingEngine"),
            metric: "max_complexity",
          },
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(relocateOutcome.status).toBe("rolled_back");
      if (relocateOutcome.status === "rolled_back") {
        const fitnessGate = relocateOutcome.gateReport?.gates.find((g) => g.gateId === "architecture_fitness");
        expect(fitnessGate?.status).toBe("failed");
        expect(fitnessGate?.reasonCode).toBe("STRUCTURAL_GOAL_UNMET");
        expect(fitnessGate?.details.kind).toBe("architecture_fitness");
        if (fitnessGate?.details.kind === "architecture_fitness") {
          expect(fitnessGate.details.structuralGoalEvaluation?.detail).toContain("relocating");
        }
      }

      // 2) Breaking class public signature / visibility (`public evaluatePricing` -> `private evaluatePricing`) -> PublicApiGate rollback
      const engineBeforeFp = computeContentFingerprint(
        fs.readFileSync(path.join(repoDir, "src/billing/orderBillingEngine.ts"), "utf8"),
      );
      const breakApiOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "compositeChangeset",
          intent: "decouple_class",
          steps: [
            {
              stepId: "narrow-method-visibility",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [
                  {
                    kind: "edit_hunks",
                    path: "src/billing/orderBillingEngine.ts",
                    expectedBeforeFingerprint: engineBeforeFp,
                    hunks: [
                      {
                        oldText: "  public evaluatePricing(order: OrderInput): PricingBreakdown {",
                        newText: "  private evaluatePricing(order: OrderInput): PricingBreakdown {",
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
        executionAuthorization: EXEC_AUTH,
      });
      expect(breakApiOutcome.status).toBe("rolled_back");
      if (breakApiOutcome.status === "rolled_back") {
        const apiGate = breakApiOutcome.gateReport?.gates.find((g) => g.gateId === "public_api");
        expect(apiGate?.status).toBe("failed");
        expect(apiGate?.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      }

      // 3) Cancelled composite transaction via AbortSignal -> clean rollback/block with lock released
      const controller = new AbortController();
      controller.abort();
      const cancelledOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: buildDecoupleClassCompositePlan(),
        executionAuthorization: EXEC_AUTH,
        signal: controller.signal,
      });
      expect(["blocked", "rolled_back"]).toContain(cancelledOutcome.status);

      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeSnapshot);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 90_000);
});
