import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";

const tempDirs: string[] = [];

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempFitnessGitRepo(files: Readonly<Record<string, string>>) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "refact-m13-fitness-e2e-"));
  tempDirs.push(outer);
  const repoDir = path.join(outer, "repo");
  const managedTempRoot = path.join(outer, "sandbox");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const allFiles: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "fitness-e2e-fixture",
        version: "1.0.0",
        type: "module",
        scripts: {
          test: "node --test tests/*.test.ts",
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
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    ...files,
  };

  for (const [relPath, content] of Object.entries(allFiles)) {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "M13 Test"]);
  runGit(repoDir, ["config", "user.email", "m13@example.com"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial fixture"]);

  return {
    repoDir,
    managedTempRoot,
    baseSha: runGit(repoDir, ["rev-parse", "HEAD"]),
  };
}

function extractText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result.content ?? []) as readonly { readonly type: string; readonly text?: string }[];
  return content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text ?? "")
    .join("\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("workflows/execute-safe-step ArchitectureFitnessGate E2E", () => {
  it("blocks and rolls back anti-cheat patches (as unknown as any + @ts-ignore) via MCP apply_verified_patch with sanitized actionableFeedback", async () => {
    const initialService = [
      "export function computeTotal(price: number, qty: number): number {",
      "  return price * qty;",
      "}",
      "",
    ].join("\n");

    const { repoDir, managedTempRoot, baseSha } = createTempFitnessGitRepo({
      "src/index.ts": 'export { computeTotal } from "./service.ts";\n',
      "src/service.ts": initialService,
      "tests/service.test.ts": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { computeTotal } from "../src/index.ts";',
        "",
        'test("computeTotal multiplies price by quantity", () => {',
        "  assert.equal(computeTotal(10, 3), 30);",
        "});",
        "",
      ].join("\n"),
    });

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const mcp = createMcpServerInstance(app);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "m13-e2e", version: "1.0.0" });

    await mcp.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const beforeFp = computeContentFingerprint(initialService);
      const res = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "general_refactor",
          allowProjectTestExecution: true,
          operations: [
            {
              kind: "replace_full",
              path: "src/service.ts",
              expectedBeforeFingerprint: beforeFp,
              content: [
                "export function computeTotal(price: number, qty: number): number {",
                "  // @ts-ignore bypass",
                "  const coerced = (price as unknown as any) * qty;",
                "  return Number(coerced);",
                "}",
                "",
              ].join("\n"),
            },
          ],
        },
      });

      expect(res.isError).toBe(true);
      const rawJson = extractText(res);
      expect(rawJson).not.toContain(repoDir);
      expect(rawJson).not.toContain(managedTempRoot);

      const parsed = JSON.parse(rawJson) as {
        readonly status: string;
        readonly gateReport: {
          readonly decision: string;
          readonly gates: readonly {
            readonly gateId: string;
            readonly status: string;
            readonly reasonCode: string;
          }[];
          readonly actionableFeedback: readonly {
            readonly gateId: string;
            readonly code: string;
            readonly file: string | null;
            readonly line: number | null;
            readonly suggestedFix: string;
          }[];
        };
      };

      expect(parsed.status).toBe("rolled_back");
      expect(parsed.gateReport.decision).toBe("blocked");
      const fitnessGate = parsed.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
      expect(fitnessGate?.status).toBe("failed");
      expect(fitnessGate?.reasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");

      const fitnessFeedback = parsed.gateReport.actionableFeedback.filter(
        (item) => item.gateId === "architecture_fitness",
      );
      expect(fitnessFeedback.length).toBeGreaterThanOrEqual(3);
      expect(fitnessFeedback.every((item) => item.code === "ANTI_CHEAT_ESCAPE_HATCH_ADDED")).toBe(true);
      expect(fitnessFeedback.every((item) => item.file === "src/service.ts")).toBe(true);

      // Main branch HEAD and source bytes strictly unchanged
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(baseSha);
      expect(fs.readFileSync(path.join(repoDir, "src/service.ts"), "utf8")).toBe(initialService);
    } finally {
      await client.close();
      await mcp.shutdown();
    }
  }, 30_000);

  it("blocks and rolls back patches that introduce a new A <-> B dependency cycle", async () => {
    const initialA = [
      'import { helperB } from "./b.ts";',
      "export function runA(x: number): number {",
      "  return helperB(x) + 1;",
      "}",
      "",
    ].join("\n");
    const initialB = [
      "export function helperB(x: number): number {",
      "  return x * 2;",
      "}",
      "",
    ].join("\n");

    const { repoDir, managedTempRoot, baseSha } = createTempFitnessGitRepo({
      "src/index.ts": 'export { runA } from "./a.ts";\n',
      "src/a.ts": initialA,
      "src/b.ts": initialB,
      "tests/app.test.ts": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { runA } from "../src/index.ts";',
        "",
        'test("runA returns 2x + 1", () => {',
        "  assert.equal(runA(5), 11);",
        "});",
        "",
      ].join("\n"),
    });

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: "src/b.ts",
            expectedBeforeFingerprint: computeContentFingerprint(initialB),
            content: [
              'import { runA } from "./a.ts";',
              "export function helperB(x: number): number {",
              "  return x < 0 ? runA(0) : x * 2;",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "test:m13",
      },
    });

    expect(outcome.status).toBe("rolled_back");
    if (outcome.status === "rolled_back" && outcome.gateReport !== null) {
      const fitnessGate = outcome.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
      expect(fitnessGate?.status).toBe("failed");
      expect(fitnessGate?.reasonCode).toBe("CYCLE_REGRESSION");
      expect(
        outcome.gateReport.actionableFeedback.some((item) => item.code === "CYCLE_REGRESSION"),
      ).toBe(true);
    }
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(baseSha);
    expect(fs.readFileSync(path.join(repoDir, "src/b.ts"), "utf8")).toBe(initialB);
  }, 30_000);

  it("enforces CYCLE_NOT_REDUCED when break_cycle fails to reduce cycles and commits +1 when cleanly breaking the cycle", async () => {
    const initialA = [
      'import { formatTag } from "./b.ts";',
      "export const DEFAULT_PREFIX = 'ORD';",
      "export function buildLabel(id: number): string {",
      "  return formatTag(id);",
      "}",
      "",
    ].join("\n");
    const initialB = [
      'import { DEFAULT_PREFIX } from "./a.ts";',
      "export function formatTag(id: number): string {",
      "  return `${DEFAULT_PREFIX}-${String(id)}`;",
      "}",
      "",
    ].join("\n");

    const { repoDir, managedTempRoot, baseSha } = createTempFitnessGitRepo({
      "src/index.ts": 'export { buildLabel } from "./a.ts";\n',
      "src/a.ts": initialA,
      "src/b.ts": initialB,
      "tests/label.test.ts": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { buildLabel } from "../src/index.ts";',
        "",
        'test("buildLabel formats order tag", () => {',
        '  assert.equal(buildLabel(42), "ORD-42");',
        "});",
        "",
      ].join("\n"),
    });

    const app = createApplication({ sandboxOptions: { managedTempRoot } });

    // 1. Negative: intent=break_cycle but cycle still exists -> CYCLE_NOT_REDUCED
    const notReduced = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "break_cycle",
        operations: [
          {
            kind: "replace_full",
            path: "src/b.ts",
            expectedBeforeFingerprint: computeContentFingerprint(initialB),
            content: [
              'import { DEFAULT_PREFIX } from "./a.ts";',
              "export function formatTag(id: number): string {",
              "  const num = String(id);",
              "  return `${DEFAULT_PREFIX}-${num}`;",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "test:m13",
      },
    });
    expect(notReduced.status).toBe("rolled_back");
    if (notReduced.status === "rolled_back" && notReduced.gateReport !== null) {
      const fitnessGate = notReduced.gateReport.gates.find(
        (g) => g.gateId === "architecture_fitness",
      );
      expect(fitnessGate?.reasonCode).toBe("CYCLE_NOT_REDUCED");
    }
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(baseSha);

    // 2. Positive: extract shared constants.ts to break A <-> B cycle -> all 4 gates green & +1 commit
    const broken = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "break_cycle",
        operations: [
          {
            kind: "create",
            path: "src/constants.ts",
            content: "export const DEFAULT_PREFIX = 'ORD';\n",
          },
          {
            kind: "replace_full",
            path: "src/a.ts",
            expectedBeforeFingerprint: computeContentFingerprint(initialA),
            content: [
              'import { formatTag } from "./b.ts";',
              'export { DEFAULT_PREFIX } from "./constants.ts";',
              "export function buildLabel(id: number): string {",
              "  return formatTag(id);",
              "}",
              "",
            ].join("\n"),
          },
          {
            kind: "replace_full",
            path: "src/b.ts",
            expectedBeforeFingerprint: computeContentFingerprint(initialB),
            content: [
              'import { DEFAULT_PREFIX } from "./constants.ts";',
              "export function formatTag(id: number): string {",
              "  return `${DEFAULT_PREFIX}-${String(id)}`;",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "test:m13",
      },
    });

    expect(broken.status).toBe("committed");
    if (broken.status === "committed") {
      expect(broken.gateReport.decision).toBe("safe_to_commit");
      const coreGates = broken.gateReport.gates.filter((g) => g.gateId !== "external_checks");
      expect(coreGates.map((g) => [g.gateId, g.status])).toEqual([
        ["typecheck", "passed"],
        ["public_api", "passed"],
        ["architecture_fitness", "passed"],
        ["project_tests", "passed"],
      ]);
      const extGate = broken.gateReport.gates.find((g) => g.gateId === "external_checks");
      expect(["passed", "skipped"]).toContain(extGate?.status);
      expect(broken.gateReport.actionableFeedback).toEqual([]);
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(broken.mergedCommitSha);
      expect(runGit(repoDir, ["rev-list", "--count", "HEAD"])).toBe("2");
      expect(runGit(repoDir, ["worktree", "list", "--porcelain"]).split("worktree ").length - 1).toBe(1);
    }
  }, 30_000);

  it("blocks and rolls back a patch that introduces a net-new blocking unknown (eval) in a clean file", async () => {
    const initialHelper = [
      "export function sum(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "",
    ].join("\n");

    const { repoDir, managedTempRoot, baseSha } = createTempFitnessGitRepo({
      "src/index.ts": 'export { sum } from "./helper.ts";\n',
      "src/helper.ts": initialHelper,
      "tests/helper.test.ts": [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { sum } from "../src/index.ts";',
        "",
        'test("sum adds two numbers", () => {',
        "  assert.equal(sum(2, 3), 5);",
        "});",
        "",
      ].join("\n"),
    });

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    try {
      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: "src/helper.ts",
              expectedBeforeFingerprint: computeContentFingerprint(initialHelper),
              content: [
                "export function dynamicEval(code: string): unknown {",
                "  return eval(code);",
                "}",
                "export function sum(a: number, b: number): number {",
                "  return a + b;",
                "}",
                "",
              ].join("\n"),
            },
          ],
        },
        executionAuthorization: {
          granted: true,
          scope: "project_test_execution",
          grantedBy: "test:blocking-unknown-added",
        },
      });

      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back" && outcome.gateReport !== null) {
        const fitnessGate = outcome.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
        expect(fitnessGate?.status).toBe("failed");
        expect(fitnessGate?.reasonCode).toBe("BLOCKING_UNKNOWN_ADDED");
        expect(
          outcome.gateReport.actionableFeedback.some(
            (item) => item.code === "BLOCKING_UNKNOWN_ADDED",
          ),
        ).toBe(true);
      }
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(baseSha);
      expect(fs.readFileSync(path.join(repoDir, "src/helper.ts"), "utf8")).toBe(initialHelper);
    } finally {
      await app.dispose();
    }
  }, 30_000);
});
