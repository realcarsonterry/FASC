import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import type { ExecutionAuthorization } from "../../../src/modules/verification/public.js";
import type { SymbolId } from "../../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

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
  grantedBy: "e2e-test-14a",
  scope: "project_test_execution",
  reason: "Verify behavior parity before and after extract_function",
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
  const entries = porcelain.split(/\r?\n/).filter((l) => l.startsWith("worktree "));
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

const PRICING_TYPES_SOURCE = [
  "export interface OrderInput {",
  "  readonly subtotal: number;",
  "  readonly tier: 'bronze' | 'silver' | 'gold' | 'vip';",
  "  readonly country: 'US' | 'EU' | 'JP';",
  "  readonly isHoliday: boolean;",
  "  readonly coupon: string | null;",
  "}",
  "",
].join("\n");

const PRICING_SOURCE = [
  "import type { OrderInput } from './pricingTypes.js';",
  "",
  "export function calculateOrderTotal(order: OrderInput): number {",
  "  let discount = 0;",
  "  if (order.tier === 'vip') {",
  "    discount += order.subtotal * 0.2;",
  "  } else if (order.tier === 'gold') {",
  "    discount += order.subtotal * 0.12;",
  "  } else if (order.tier === 'silver') {",
  "    discount += order.subtotal * 0.05;",
  "  }",
  "  if (order.isHoliday && order.subtotal >= 100) {",
  "    discount += 15;",
  "  }",
  "  if (order.coupon === 'SAVE10') {",
  "    discount += 10;",
  "  } else if (order.coupon === 'HALF' && order.subtotal <= 50) {",
  "    discount += order.subtotal * 0.5;",
  "  }",
  "  const discounted = Math.max(0, order.subtotal - discount);",
  "  let taxRate = 0.08;",
  "  if (order.country === 'EU') {",
  "    taxRate = 0.2;",
  "  } else if (order.country === 'JP') {",
  "    taxRate = 0.1;",
  "  }",
  "  return Math.round(discounted * (1 + taxRate) * 100) / 100;",
  "}",
  "",
].join("\n");

const BEHAVIOR_TEST_SCRIPT = [
  "import assert from 'node:assert/strict';",
  "import { calculateOrderTotal } from '../src/pricing.ts';",
  "",
  "const cases = [",
  "  [{ subtotal: 200, tier: 'vip', country: 'US', isHoliday: true, coupon: 'SAVE10' }, 145.8],",
  "  [{ subtotal: 100, tier: 'gold', country: 'EU', isHoliday: false, coupon: null }, 105.6],",
  "  [{ subtotal: 100, tier: 'silver', country: 'JP', isHoliday: true, coupon: null }, 88],",
  "  [{ subtotal: 40, tier: 'bronze', country: 'US', isHoliday: false, coupon: 'HALF' }, 21.6],",
  "  [{ subtotal: 20, tier: 'bronze', country: 'EU', isHoliday: true, coupon: 'SAVE10' }, 12],",
  "];",
  "for (const [input, expected] of cases) {",
  "  assert.equal(calculateOrderTotal(input), expected);",
  "}",
  "",
].join("\n");

function createTempTsGitRepo(extraFiles?: Readonly<Record<string, string>>): {
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m33-14a-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const managedTempRoot = path.join(baseDir, "sandbox-temp");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const files: Record<string, string> = {
    "package.json": JSON.stringify(
      {
        name: "m33-14a-fixture",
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
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      },
      null,
      2,
    ),
    "src/index.ts": "export { calculateOrderTotal } from './pricing.js';\nexport type { OrderInput } from './pricingTypes.js';\n",
    "src/pricingTypes.ts": PRICING_TYPES_SOURCE,
    "src/pricing.ts": PRICING_SOURCE,
    "test/behavior.test.mjs": BEHAVIOR_TEST_SCRIPT,
    ...extraFiles,
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "FASC 14A Bot"]);
  git(repoDir, ["config", "user.email", "14a@example.com"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "initial"]);
  return { repoDir, managedTempRoot, initialSha: git(repoDir, ["rev-parse", "HEAD"]) };
}

describe("Task 14A E2E: restricted TS extract_function + StructuralGoal complexity reduction", () => {
  it("commits extractFunction via executeSafeRefactorStep with behavior test parity and strictly lower max complexity", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo();
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const targetSymbol = sym("sym:v1|src/pricing.ts|function|calculateOrderTotal");

    try {
      const beforeSlice = await app.getRefactorSlice({ targetPath: repoDir, file: wp("src/pricing.ts") });
      expect(beforeSlice.ok).toBe(true);
      if (!beforeSlice.ok) return;
      const baseTarget = beforeSlice.value.slice.symbols.find((s) => s.symbolId === targetSymbol);
      expect(baseTarget).toBeDefined();
      const baselineComplexity = baseTarget!.maxComplexity;
      expect(baselineComplexity).toBe(11);

      // Dry-run leaves disk and HEAD untouched
      const beforeSnap = snapshotRepo(repoDir);
      const dryRun = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dryRun: true,
        transform: {
          kind: "extractFunction",
          symbolId: targetSymbol,
          newFunctionName: "computeOrderDiscount",
          startLine: 5,
          endLine: 19,
        },
        structuralGoal: {
          intent: "extract_function",
          target: targetSymbol,
          metric: "max_complexity",
        },
      });
      expect(dryRun.status).toBe("dry_run_ready");
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeSnap);

      // Real Git Worktree transaction with behavioral tests + StructuralGoal
      const committed = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "extractFunction",
          symbolId: targetSymbol,
          newFunctionName: "computeOrderDiscount",
          startLine: 5,
          endLine: 19,
        },
        structuralGoal: {
          intent: "extract_function",
          target: targetSymbol,
          metric: "max_complexity",
        },
      });

      expect(committed.status, JSON.stringify(committed)).toBe("committed");
      if (committed.status !== "committed") return;
      expect(committed.mergedCommitSha).not.toBe(initialSha);

      const testGate = committed.gateReport.gates.find((g) => g.gateId === "project_tests");
      expect(testGate?.status).toBe("passed");
      const fitnessGate = committed.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
      expect(fitnessGate?.status).toBe("passed");

      // Measure post-commit complexity for both target and extracted helper
      const afterSlice = await app.getRefactorSlice({ targetPath: repoDir, file: wp("src/pricing.ts") });
      expect(afterSlice.ok).toBe(true);
      if (!afterSlice.ok) return;
      const afterTarget = afterSlice.value.slice.symbols.find((s) => s.symbolId === targetSymbol);
      const extracted = afterSlice.value.slice.symbols.find((s) => s.name === "computeOrderDiscount");
      expect(afterTarget).toBeDefined();
      expect(extracted).toBeDefined();
      expect(afterTarget!.maxComplexity).toBe(3);
      expect(extracted!.maxComplexity).toBe(9);
      expect(Math.max(afterTarget!.maxComplexity, extracted!.maxComplexity)).toBeLessThan(baselineComplexity);

      // Behavior test suite passes on the committed repository directly
      execFileSync(process.execPath, ["--experimental-strip-types", "test/behavior.test.mjs"], {
        cwd: repoDir,
        stdio: "pipe",
      });
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("is reachable via CLI `fasc refactor extract --verify-complexity-drop` and commits cleanly", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo();
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    let stdout = "";
    let stderr = "";
    try {
      const code = await runCli(
        [
          "node",
          "fasc",
          "refactor",
          "extract",
          repoDir,
          "--symbol",
          "sym:v1|src/pricing.ts|function|calculateOrderTotal",
          "--name",
          "computeOrderDiscount",
          "--start-line",
          "5",
          "--end-line",
          "19",
          "--verify-complexity-drop",
          "--allow-exec",
          "--json",
        ],
        app,
        {
          writeStdout: (chunk) => {
            stdout += chunk;
          },
          writeStderr: (chunk) => {
            stderr += chunk;
          },
        },
      );
      expect(code, stderr).toBe(0);
      const parsed = JSON.parse(stdout) as { status: string; mergedCommitSha?: string };
      expect(parsed.status).toBe("committed");
      expect(parsed.mergedCommitSha).not.toBe(initialSha);
      const updated = fs.readFileSync(path.join(repoDir, "src/pricing.ts"), "utf8");
      expect(updated).toContain("discount = computeOrderDiscount(order, discount);");
      expect(updated).toContain("function computeOrderDiscount(order: OrderInput, discount: number): number {");
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("blocks anti-cheat relocation claiming extract_function max_complexity reduction with STRUCTURAL_GOAL_UNMET and rolls back cleanly", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo();
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const beforeSnap = snapshotRepo(repoDir);
    const targetSymbol = sym("sym:v1|src/pricing.ts|function|calculateOrderTotal");

    try {
      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "moveSymbol",
          symbolId: targetSymbol,
          targetFile: "src/pricingRelocated.ts",
          preserveReExport: true,
        },
        structuralGoal: {
          intent: "extract_function",
          target: targetSymbol,
          metric: "max_complexity",
        },
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        const fitnessGate = outcome.gateReport?.gates.find((g) => g.gateId === "architecture_fitness");
        expect(fitnessGate?.status).toBe("failed");
        expect(fitnessGate?.reasonCode).toBe("STRUCTURAL_GOAL_UNMET");
      }
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeSnap);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("blocks unsafe control flow with zero writes and rejects non-TS languages with CAPABILITY_UNSUPPORTED", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo({
      "src/unsafeFlow.ts": [
        "export function guarded(x: number): number {",
        "  if (x < 0) {",
        "    return -1;",
        "  }",
        "  return x * 2;",
        "}",
        "",
      ].join("\n"),
      "pyapp/pyproject.toml": "[project]\nname = 'pyapp'\nversion = '0.1.0'\n",
      "pyapp/main.py": "def run(x):\n    return x + 1\n",
    });
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const beforeSnap = snapshotRepo(repoDir);

    try {
      const unsafeOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        projectId: "typescript:.",
        transform: {
          kind: "extractFunction",
          symbolId: "sym:v1|src/unsafeFlow.ts|function|guarded",
          newFunctionName: "badExtract",
          startLine: 2,
          endLine: 4,
        },
      });
      expect(unsafeOutcome.status).toBe("blocked");
      if (unsafeOutcome.status === "blocked") {
        expect(unsafeOutcome.reason.code).toBe("UNSAFE_CONTROL_FLOW");
      }

      const pyOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        projectId: "python:pyapp",
        transform: {
          kind: "extractFunction",
          symbolId: "sym:v1|pyapp/main.py|function|run",
          newFunctionName: "helper",
          startLine: 2,
          endLine: 2,
        },
      });
      expect(pyOutcome.status).toBe("blocked");
      if (pyOutcome.status === "blocked") {
        expect(pyOutcome.reason.code).toBe("CAPABILITY_UNSUPPORTED");
      }

      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeSnap);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);
});
