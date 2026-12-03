import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../../src/modules/verification/public.js";
import type { SafeRefactorOutcome } from "../../../src/workflows/execute-safe-step/index.js";

const tempDirsToCleanup: string[] = [];

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempGitRenameRepo(): {
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
} {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "refact-m7-e2e-"));
  tempDirsToCleanup.push(outer);
  const repoDir = path.join(outer, "repo");
  const managedTempRoot = path.join(outer, "sandbox-root");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "rename-e2e-fixture",
        version: "1.0.0",
        type: "module",
        scripts: {
          test: "node --test test/app.test.mjs",
        },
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
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "src/index.ts": [
      'export { formatInvoiceBadge } from "./formatter.ts";',
      "export function publicDirectApi(code: string): string {",
      '  return `PUB:${code}`;',
      "}",
      "",
    ].join("\n"),
    "src/pricing.ts": [
      "// computeDiscount comment stays untouched",
      "export function computeDiscount(subtotal: number): number {",
      '  const tag = "computeDiscount";',
      "  return subtotal >= 100 ? Math.round(subtotal * 0.1) + tag.length - tag.length : 0;",
      "}",
      "export const discountRegistry = { computeDiscount };",
      "",
    ].join("\n"),
    "src/formatter.ts": [
      'import { computeDiscount, discountRegistry } from "./pricing.ts";',
      'import { computeDiscount as calcDiscountAlias } from "./pricing.ts";',
      "",
      "export function formatInvoiceBadge(subtotal: number): string {",
      "  const localShadowCheck = (() => {",
      "    const computeDiscount = 1;",
      "    return computeDiscount;",
      "  })();",
      "  const d1 = computeDiscount(subtotal);",
      "  const d2 = calcDiscountAlias(subtotal);",
      "  const d3 = discountRegistry.computeDiscount(subtotal);",
      "  return `${String(d1)}:${String(d2)}:${String(d3)}:${String(localShadowCheck)}`;",
      "}",
      "",
    ].join("\n"),
    "src/dynamicLoader.ts": [
      "export async function loadRuntimePlugin(specifier: string): Promise<unknown> {",
      "  return import(specifier);",
      "}",
      "export function helperInDynamicFile(): string {",
      '  return "dynamic-helper";',
      "}",
      "",
    ].join("\n"),
    "test/app.test.mjs": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { formatInvoiceBadge, publicDirectApi } from "../src/index.ts";',
      "",
      'test("formatInvoiceBadge produces deterministic output", () => {',
      '  assert.equal(formatInvoiceBadge(200), "20:20:20:1");',
      '  assert.equal(publicDirectApi("A1"), "PUB:A1");',
      "});",
      "",
    ].join("\n"),
  };

  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "Refact E2E"]);
  runGit(repoDir, ["config", "user.email", "e2e@refact.local"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial fixture"]);
  const initialSha = runGit(repoDir, ["rev-parse", "HEAD"]);

  return { repoDir, managedTempRoot, initialSha };
}

function snapshotRepoBytes(repoDir: string): ReadonlyMap<string, Buffer> {
  const result = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else {
        result.set(path.relative(repoDir, abs), fs.readFileSync(abs));
      }
    }
  };
  walk(repoDir);
  return result;
}

function assertSnapshotsIdentical(
  before: ReadonlyMap<string, Buffer>,
  after: ReadonlyMap<string, Buffer>,
): void {
  expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  for (const [relPath, beforeBuf] of before.entries()) {
    const afterBuf = after.get(relPath);
    expect(afterBuf !== undefined && afterBuf.equals(beforeBuf), `Changed file: ${relPath}`).toBe(
      true,
    );
  }
}

afterEach(() => {
  while (tempDirsToCleanup.length > 0) {
    const dir = tempDirsToCleanup.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("M7 renameSymbol end-to-end safe refactor pipeline", () => {
  it("commits cross-file semantic rename through the unified workflow, preserves Public API and tests, and stores sanitized evidence", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitRenameRepo();
    const app = createApplication({ sandboxOptions: { managedTempRoot } });

    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "renameSymbol",
        symbolId: "sym:v1|src/pricing.ts|function|computeDiscount",
        newName: "calculateOrderDiscount",
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
        reason: "Run fixture test suite after rename.",
      },
    });

    expect(outcome.status).toBe("committed");
    if (outcome.status !== "committed") {
      return;
    }

    expect(outcome.plan.operation).toBe("renameSymbol");
    expect(outcome.receipt.operation).toBe("renameSymbol");
    expect(outcome.baseSha).toBe(initialSha);
    expect(outcome.mergedCommitSha).not.toBe(initialSha);
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(outcome.mergedCommitSha);
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
    expect(runGit(repoDir, ["log", "-1", "--pretty=%s"])).toContain(
      "refactor: rename computeDiscount to calculateOrderDiscount in src/pricing.ts",
    );

    const pricingAfter = fs.readFileSync(path.join(repoDir, "src/pricing.ts"), "utf8");
    expect(pricingAfter).toContain("// computeDiscount comment stays untouched");
    expect(pricingAfter).toContain("export function calculateOrderDiscount(subtotal: number)");
    expect(pricingAfter).toContain('const tag = "computeDiscount";');
    expect(pricingAfter).toContain(
      "export const discountRegistry = { computeDiscount: calculateOrderDiscount };",
    );

    const formatterAfter = fs.readFileSync(path.join(repoDir, "src/formatter.ts"), "utf8");
    expect(formatterAfter).toContain(
      'import { calculateOrderDiscount, discountRegistry } from "./pricing.ts";',
    );
    expect(formatterAfter).toContain(
      'import { calculateOrderDiscount as calcDiscountAlias } from "./pricing.ts";',
    );
    expect(formatterAfter).toContain("const computeDiscount = 1;");

    const evidence = await app.getEvidence({ evidenceId: outcome.evidenceId });
    expect(evidence.ok).toBe(true);
    if (evidence.ok) {
      expect(evidence.value.operation).toBe("renameSymbol");
      expect(evidence.value.target.newName).toBe("calculateOrderDiscount");
      const serialized = JSON.stringify(evidence.value);
      expect(serialized).not.toContain(repoDir);
      expect(serialized).not.toContain(managedTempRoot);
    }

    // Confirm zero leftover temp branches or worktrees
    expect(runGit(repoDir, ["branch", "--list", "refact/*"])).toBe("");
    expect(runGit(repoDir, ["worktree", "list", "--porcelain"]).split("worktree ").length - 1).toBe(
      1,
    );
  }, 45_000);

  it("intercepts Public API breaking rename via PublicApiGate and rolls back cleanly with zero changes on main", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitRenameRepo();
    const beforeSnapshot = snapshotRepoBytes(repoDir);
    const app = createApplication({ sandboxOptions: { managedTempRoot } });

    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "renameSymbol",
        symbolId: "sym:v1|src/index.ts|function|publicDirectApi",
        newName: "publicDirectApiV2",
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });

    expect(outcome.status).toBe("rolled_back");
    if (outcome.status === "rolled_back") {
      expect(outcome.reason.code).toBe("VERIFICATION_BLOCKED");
      const publicApiGate = outcome.gateReport?.gates.find((g) => g.gateId === "public_api");
      expect(publicApiGate?.status).toBe("failed");
      expect(publicApiGate?.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    }

    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
    assertSnapshotsIdentical(beforeSnapshot, snapshotRepoBytes(repoDir));

    // Also verify disabling public_api gate cannot bypass protection (falls back to plan-time block).
    const bypassedAttempt = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "renameSymbol",
        symbolId: "sym:v1|src/index.ts|function|publicDirectApi",
        newName: "publicDirectApiV2",
      },
      verificationPolicy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        gates: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
          public_api: { enabled: false, required: false },
        },
      },
    });
    expect(bypassedAttempt.status).toBe("blocked");
    if (bypassedAttempt.status === "blocked") {
      expect(bypassedAttempt.reason.code).toBe("PUBLIC_API_RENAME_BLOCKED");
    }
  }, 45_000);

  it("blocks renaming a symbol in a file with an associated dynamic_import blocking unknown", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitRenameRepo();
    const beforeSnapshot = snapshotRepoBytes(repoDir);
    const app = createApplication({ sandboxOptions: { managedTempRoot } });

    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "renameSymbol",
        symbolId: "sym:v1|src/dynamicLoader.ts|function|helperInDynamicFile",
        newName: "renamedDynamicHelper",
      },
    });

    expect(outcome.status).toBe("blocked");
    if (outcome.status === "blocked") {
      expect(outcome.reason.code).toBe("BLOCKING_UNKNOWN_REQUIRES_APPROVAL");
      expect(outcome.approvals.length).toBeGreaterThan(0);
      expect(outcome.approvals[0]?.status).toBe("missing_approval");
    }

    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
    assertSnapshotsIdentical(beforeSnapshot, snapshotRepoBytes(repoDir));
  }, 30_000);

  it("supports CLI refactor rename with --dry-run and real Git commit via --allow-exec --json", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitRenameRepo();
    const app = createApplication({ sandboxOptions: { managedTempRoot } });

    const run = async (argv: readonly string[]) => {
      let stdout = "";
      let stderr = "";
      const code = await runCli(["node", "refact-mcp", ...argv], app, {
        writeStdout: (chunk) => {
          stdout += chunk;
        },
        writeStderr: (chunk) => {
          stderr += chunk;
        },
      });
      return { code, stdout, stderr };
    };

    const dryRun = await run([
      "refactor",
      "rename",
      repoDir,
      "--symbol",
      "sym:v1|src/pricing.ts|function|computeDiscount",
      "--new-name",
      "calculateOrderDiscount",
      "--dry-run",
    ]);
    expect(dryRun.code).toBe(0);
    expect(dryRun.stderr).toBe("");
    expect(dryRun.stdout).toContain("Status: dry_run_ready");
    expect(dryRun.stdout).toContain("Plan: rename computeDiscount -> calculateOrderDiscount");
    expect(dryRun.stdout).not.toContain(repoDir);
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);

    const committed = await run([
      "refactor",
      "rename",
      repoDir,
      "--symbol",
      "sym:v1|src/pricing.ts|function|computeDiscount",
      "--new-name",
      "calculateOrderDiscount",
      "--allow-exec",
      "--json",
    ]);
    expect(committed.code).toBe(0);
    const parsed = JSON.parse(committed.stdout) as SafeRefactorOutcome;
    expect(parsed.status).toBe("committed");
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).not.toBe(initialSha);
  }, 45_000);
});
