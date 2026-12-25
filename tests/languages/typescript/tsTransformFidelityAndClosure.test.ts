import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import {
  applyTransformPlan,
  planMoveSymbol,
  planRenameSymbol,
} from "../../../src/languages/typescript/transforms/planApplier.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid path: ${raw}`);
  return res.value;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempTsWorkspace(
  files: Readonly<Record<string, string>>,
  options?: { readonly initGit?: boolean },
): { readonly repoDir: string; readonly managedTempRoot: string; readonly initialSha: string } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m33-t12-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const managedTempRoot = path.join(baseDir, "sandbox-temp");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const defaultFiles: Record<string, string> = {
    "package.json": JSON.stringify(
      { name: "m33-t12-fixture", version: "1.0.0", type: "module" },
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
          experimentalDecorators: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      },
      null,
      2,
    ),
    ...files,
  };

  for (const [rel, content] of Object.entries(defaultFiles)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  let initialSha = "";
  if (options?.initGit === true) {
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "FASC Test"]);
    git(repoDir, ["config", "user.email", "test@example.com"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "initial"]);
    initialSha = git(repoDir, ["rev-parse", "HEAD"]);
  }
  return { repoDir, managedTempRoot, initialSha };
}

function snapshotFiles(rootDir: string): Map<string, Buffer> {
  const snap = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else snap.set(path.relative(rootDir, abs), fs.readFileSync(abs));
    }
  };
  walk(rootDir);
  return snap;
}

describe("Task 12 Stage 1: TS transform local style & comment ownership fidelity", () => {
  it("preserves BOM, CRLF, single quotes, no-semicolons, file header, JSDoc, and untouched formatting on moveSymbol (golden diff)", () => {
    const sourceContent = [
      "\uFEFF// @license MIT",
      "",
      "import { tag } from './tag.js'",
      "",
      "/** Formats a greeting with tag. */",
      "export function formatGreeting(name: string): string {",
      "    return `${tag}:${name}`",
      "}",
      "",
      "export function untouchedStyle(  a: number,  b: number  ): number {",
      "    return a + b",
      "}",
      "",
    ].join("\r\n");

    const consumerContent = [
      "\uFEFF// Consumer header",
      "",
      "import { formatGreeting, untouchedStyle } from './source.js'",
      "",
      "export const output = `${formatGreeting('ada')}-${untouchedStyle(  1,  2  )}`",
      "",
    ].join("\r\n");

    const { repoDir } = createTempTsWorkspace({
      "src/tag.ts": "export const tag = 'hello'\r\n",
      "src/source.ts": sourceContent,
      "src/consumer.ts": consumerContent,
    });

    const planRes = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/source.ts|function|formatGreeting",
      targetPath: wp("src/greeting.ts"),
      preserveReExport: false,
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;

    const applyRes = applyTransformPlan({
      workspaceRoot: repoDir,
      plan: planRes.value,
    });
    expect(applyRes.ok).toBe(true);

    const updatedSource = fs.readFileSync(path.join(repoDir, "src/source.ts"), "utf8");
    const updatedConsumer = fs.readFileSync(path.join(repoDir, "src/consumer.ts"), "utf8");
    const createdTarget = fs.readFileSync(path.join(repoDir, "src/greeting.ts"), "utf8");

    // Source keeps BOM, CRLF, file header, untouched double-spaced signature, and removes moved JSDoc + function
    expect(updatedSource).toBe(
      [
        "\uFEFF// @license MIT",
        "",
        "export function untouchedStyle(  a: number,  b: number  ): number {",
        "    return a + b",
        "}",
        "",
      ].join("\r\n"),
    );

    // Target receives JSDoc + function with source's single-quote, no-semicolon, CRLF style
    expect(createdTarget).toBe(
      [
        "import { tag } from './tag.js'",
        "",
        "/** Formats a greeting with tag. */",
        "export function formatGreeting(name: string): string {",
        "    return `${tag}:${name}`",
        "}",
        "",
      ].join("\r\n"),
    );

    // Consumer keeps BOM, CRLF, single quotes, no-semicolons, header, and untouched call spacing
    expect(updatedConsumer).toBe(
      [
        "\uFEFF// Consumer header",
        "",
        "import { untouchedStyle } from './source.js'",
        "import { formatGreeting } from './greeting.js'",
        "",
        "export const output = `${formatGreeting('ada')}-${untouchedStyle(  1,  2  )}`",
        "",
      ].join("\r\n"),
    );
  });

  it("preserves BOM, CRLF, quotes, no-semicolons, and untouched spacing on renameSymbol (golden diff)", () => {
    const sourceContent = [
      "\uFEFF// @license MIT",
      "",
      "/** Computes sum. */",
      "export function calcTotal(  a: number,  b: number  ): number {",
      "    return a + b",
      "}",
      "",
    ].join("\r\n");

    const consumerContent = [
      "\uFEFFimport { calcTotal } from './math.js'",
      "",
      "export const value = calcTotal(  3,  4  )",
      "",
    ].join("\r\n");

    const { repoDir } = createTempTsWorkspace({
      "src/math.ts": sourceContent,
      "src/use.ts": consumerContent,
    });

    const planRes = planRenameSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/math.ts|function|calcTotal",
      newName: "computeSum",
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;

    const applyRes = applyTransformPlan({
      workspaceRoot: repoDir,
      plan: planRes.value,
    });
    expect(applyRes.ok).toBe(true);

    expect(fs.readFileSync(path.join(repoDir, "src/math.ts"), "utf8")).toBe(
      sourceContent.replace("calcTotal", "computeSum"),
    );
    expect(fs.readFileSync(path.join(repoDir, "src/use.ts"), "utf8")).toBe(
      consumerContent.replace(/calcTotal/g, "computeSum"),
    );
  });

  it("rejects COMMENT_OWNERSHIP_UNCLEAR for attached header/directive, ambiguous inter-statement comment, and trailing inline directive", () => {
    const { repoDir } = createTempTsWorkspace({
      "src/attachedHeader.ts": [
        "// @license MIT",
        "export function alpha(): number { return 1; }",
        "",
      ].join("\n"),
      "src/ambiguousComment.ts": [
        "export const first = 1;",
        "// belongs to first or second?",
        "export function beta(): number { return 2; }",
        "",
      ].join("\n"),
      "src/trailingDirective.ts": [
        "export function gamma(): number { return 3; } // @ts-ignore",
        "",
      ].join("\n"),
    });

    const cases = [
      "sym:v1|src/attachedHeader.ts|function|alpha",
      "sym:v1|src/ambiguousComment.ts|function|beta",
      "sym:v1|src/trailingDirective.ts|function|gamma",
    ];
    for (const symbolId of cases) {
      const res = planMoveSymbol({
        workspaceRoot: repoDir,
        tsconfigPath: wp("tsconfig.json"),
        symbolId,
        targetPath: wp("src/dest.ts"),
        preserveReExport: false,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("COMMENT_OWNERSHIP_UNCLEAR");
      }
    }
  });
});

describe("Task 12 Stage 2: Read-only slice closure & risk evidence", () => {
  it("reports exclusive private closure, shared private deps, mutable state, cycle IDs, and risk signals with zero disk writes", async () => {
    const { repoDir } = createTempTsWorkspace({
      "src/cyclePeer.ts": [
        "import { formatWithShared } from './monolith.js';",
        "export function peerHelper(): string { return formatWithShared('p'); }",
        "",
      ].join("\n"),
      "src/monolith.ts": [
        "import { peerHelper } from './cyclePeer.js';",
        "",
        "let counter = 0;",
        "function sharedTrim(s: string): string { return s.trim(); }",
        "function exclusiveUpper(s: string): string { return s.toUpperCase(); }",
        "",
        "export function cleanExport(raw: string): string {",
        "  return exclusiveUpper(raw);",
        "}",
        "",
        "export function formatWithShared(raw: string): string {",
        "  counter += 1;",
        "  return sharedTrim(raw) + String(counter);",
        "}",
        "",
        "export function otherSharedUser(raw: string): string {",
        "  return sharedTrim(raw) + peerHelper().length;",
        "}",
        "",
      ].join("\n"),
    });

    const before = snapshotFiles(repoDir);
    const app = createApplication();
    const res = await app.getRefactorSlice({
      targetPath: repoDir,
      file: wp("src/monolith.ts"),
    });
    const after = snapshotFiles(repoDir);

    expect(after).toEqual(before);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const candidates = res.value.slice.advice.closureCandidates ?? [];
    const clean = candidates.find((c) => c.name === "cleanExport");
    expect(clean).toBeDefined();
    expect(clean?.exclusivePrivateClosureNames).toEqual(["exclusiveUpper"]);
    expect(clean?.sharedPrivateDependencyNames).toEqual([]);
    expect(clean?.mutableStateDependencyNames).toEqual([]);
    expect(clean?.riskSignals).toEqual([]);
    expect(clean?.evidenceLocations.map((l) => l.name)).toContain("exclusiveUpper");

    const sharedStateful = candidates.find((c) => c.name === "formatWithShared");
    expect(sharedStateful).toBeDefined();
    expect(sharedStateful?.sharedPrivateDependencyNames).toEqual(["sharedTrim"]);
    expect(sharedStateful?.mutableStateDependencyNames).toEqual(["counter"]);
    expect(sharedStateful?.cycleIds.length).toBeGreaterThan(0);
    expect(sharedStateful?.riskSignals).toContain("shared_private_dependency");
    expect(sharedStateful?.riskSignals).toContain("mutable_module_state");
    expect(sharedStateful?.riskSignals).toContain("participates_in_cycle");
  });
});

describe("Task 12 Stage 3: Opt-in bounded private closure & plain class moveSymbol", () => {
  it("preserves default conservative rejections when closure / allowPlainClass are not enabled", () => {
    const { repoDir } = createTempTsWorkspace({
      "src/mod.ts": [
        "function privHelper(x: number): number { return x * 2; }",
        "export function compute(x: number): number { return privHelper(x) + 1; }",
        "export class PlainBox { constructor(public readonly value: number) {} }",
        "",
      ].join("\n"),
    });

    const privDefault = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/mod.ts|function|compute",
      targetPath: wp("src/out.ts"),
      preserveReExport: false,
    });
    expect(privDefault.ok).toBe(false);
    if (!privDefault.ok) expect(privDefault.error.code).toBe("PRIVATE_DEPENDENCY_BLOCKED");

    const classDefault = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/mod.ts|class|PlainBox",
      targetPath: wp("src/box.ts"),
      preserveReExport: false,
    });
    expect(classDefault.ok).toBe(false);
    if (!classDefault.ok) expect(classDefault.error.code).toBe("UNSUPPORTED_SYMBOL_KIND");
  });

  it("moves provably exclusive transitive private closure in source initialization order and rejects shared/limit/circular/conflict cases", () => {
    const { repoDir } = createTempTsWorkspace({
      "src/mod.ts": [
        "const BASE_OFFSET = 10;",
        "const SCALED_OFFSET = BASE_OFFSET * 2;",
        "function addOffset(x: number): number { return x + SCALED_OFFSET; }",
        "",
        "export function runExclusive(x: number): number {",
        "  return addOffset(x);",
        "}",
        "",
        "function sharedUtil(x: number): number { return x + 1; }",
        "export function userA(x: number): number { return sharedUtil(x); }",
        "export function userB(x: number): number { return sharedUtil(x); }",
        "",
        "const FWD_B = FWD_A + 1;",
        "const FWD_A = 5;",
        "export function usesForward(): number { return FWD_B; }",
        "",
      ].join("\n"),
      "src/conflictTarget.ts": "function addOffset(): number { return 0; }\nexport const k = addOffset();\n",
    });

    // 1) Shared private dependency rejected
    const sharedRes = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/mod.ts|function|userA",
      targetPath: wp("src/userA.ts"),
      preserveReExport: false,
      closure: { includePrivateDependencies: true, maxSymbols: 5 },
    });
    expect(sharedRes.ok).toBe(false);
    if (!sharedRes.ok) {
      expect(sharedRes.error.code).toBe("SHARED_PRIVATE_DEPENDENCY");
      expect(sharedRes.error.evidence?.dependencyChain).toEqual(["userA", "sharedUtil", "userB"]);
    }

    // 2) Closure limit exceeded rejected (needs 4 symbols: runExclusive + 3 privates)
    const limitRes = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/mod.ts|function|runExclusive",
      targetPath: wp("src/exclusive.ts"),
      preserveReExport: false,
      closure: { includePrivateDependencies: true, maxSymbols: 2 },
    });
    expect(limitRes.ok).toBe(false);
    if (!limitRes.ok) expect(limitRes.error.code).toBe("CLOSURE_LIMIT_EXCEEDED");

    // 3) Forward/circular const initialization rejected
    const forwardRes = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/mod.ts|function|usesForward",
      targetPath: wp("src/fwd.ts"),
      preserveReExport: false,
      closure: { includePrivateDependencies: true, maxSymbols: 5 },
    });
    expect(forwardRes.ok).toBe(false);
    if (!forwardRes.ok) expect(forwardRes.error.code).toBe("CIRCULAR_INITIALIZATION_BLOCKED");

    // 4) Target conflict on moved private helper name rejected
    const conflictRes = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/mod.ts|function|runExclusive",
      targetPath: wp("src/conflictTarget.ts"),
      preserveReExport: false,
      closure: { includePrivateDependencies: true, maxSymbols: 5 },
    });
    expect(conflictRes.ok).toBe(false);
    if (!conflictRes.ok) expect(conflictRes.error.code).toBe("TARGET_SYMBOL_CONFLICT");

    // 5) Valid bounded exclusive closure succeeds and preserves initialization order
    const okPlan = planMoveSymbol({
      workspaceRoot: repoDir,
      tsconfigPath: wp("tsconfig.json"),
      symbolId: "sym:v1|src/mod.ts|function|runExclusive",
      targetPath: wp("src/exclusive.ts"),
      preserveReExport: false,
      closure: { includePrivateDependencies: true, maxSymbols: 5 },
    });
    expect(okPlan.ok).toBe(true);
    if (!okPlan.ok) return;
    expect(okPlan.value.movedPrivateSymbols).toEqual(["BASE_OFFSET", "SCALED_OFFSET", "addOffset"]);

    const applied = applyTransformPlan({
      workspaceRoot: repoDir,
      plan: okPlan.value,
    });
    expect(applied.ok).toBe(true);

    const targetText = fs.readFileSync(path.join(repoDir, "src/exclusive.ts"), "utf8");
    expect(targetText.indexOf("BASE_OFFSET")).toBeLessThan(targetText.indexOf("SCALED_OFFSET"));
    expect(targetText.indexOf("SCALED_OFFSET")).toBeLessThan(targetText.indexOf("addOffset"));
    expect(targetText.indexOf("addOffset")).toBeLessThan(targetText.indexOf("export function runExclusive"));
  });

  it("rejects abstract, decorated, static-block, and impure-static-field classes even with allowPlainClass", () => {
    const { repoDir } = createTempTsWorkspace({
      "src/classes.ts": [
        "function Dec(target: unknown): void { void target; }",
        "export abstract class AbsBox { abstract get(): number; }",
        "@Dec export class DecBox { value = 1; }",
        "export class StaticBlockBox { static x = 0; static { StaticBlockBox.x = 1; } }",
        "function initVal(): number { return 42; }",
        "export class ImpureStaticBox { static val = initVal(); }",
        "",
      ].join("\n"),
    });

    const expectations: readonly { readonly name: string; readonly code: string }[] = [
      { name: "AbsBox", code: "UNSUPPORTED_SYMBOL_KIND" },
      { name: "DecBox", code: "UNSUPPORTED_DECORATOR" },
      { name: "StaticBlockBox", code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED" },
      { name: "ImpureStaticBox", code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED" },
    ];
    for (const item of expectations) {
      const res = planMoveSymbol({
        workspaceRoot: repoDir,
        tsconfigPath: wp("tsconfig.json"),
        symbolId: `sym:v1|src/classes.ts|class|${item.name}`,
        targetPath: wp(`src/${item.name}.ts`),
        preserveReExport: false,
        allowPlainClass: true,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe(item.code);
    }
  });

  it("rolls back opt-in plain class move cleanly when cross-public-entry breaks Public API", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsWorkspace(
      {
        "package.json": JSON.stringify(
          {
            name: "plain-class-fixture",
            version: "1.0.0",
            type: "module",
            exports: { ".": "./src/index.ts" },
            scripts: { test: "node test/invoice.test.mjs" },
          },
          null,
          2,
        ),
        "test/invoice.test.mjs": [
          "import assert from 'node:assert/strict';",
          "import fs from 'node:fs';",
          "import path from 'node:path';",
          "const idx = fs.readFileSync(path.resolve('src/index.ts'), 'utf8');",
          "assert.ok(idx.includes('InvoiceCalculator'), 'index must still export InvoiceCalculator');",
          "",
        ].join("\n"),
        "src/index.ts": [
          "/** Plain invoice calculator. */",
          "export class InvoiceCalculator {",
          "  public static readonly DEFAULT_TAX = 0.1;",
          "  constructor(private readonly rate: number = InvoiceCalculator.DEFAULT_TAX) {}",
          "  compute(amount: number): number {",
          "    return amount * (1 + this.rate);",
          "  }",
          "}",
          "",
        ].join("\n"),
        "src/consumer.ts": [
          "import { InvoiceCalculator } from './index.js';",
          "export function calcTotal(amount: number): number {",
          "  return new InvoiceCalculator().compute(amount);",
          "}",
          "",
        ].join("\n"),
      },
      { initGit: true },
    );

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const execAuth = {
      granted: true as const,
      scope: "project_test_execution" as const,
      grantedBy: "test:task12",
      reason: "Verify plain class move behavior in isolated fixture.",
    };

    try {
      // 1) Breaking public API (preserveReExport: false on package export entry) -> full rollback!
      const beforeRollback = snapshotFiles(repoDir);
      const blockedRes = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dryRun: false,
        executionAuthorization: execAuth,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/index.ts|class|InvoiceCalculator",
          targetFile: "src/invoiceCalculator.ts",
          preserveReExport: false,
          allowPlainClass: true,
        },
      });
      expect(blockedRes.status).toBe("rolled_back");
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotFiles(repoDir)).toEqual(beforeRollback);
    } finally {
      await app.dispose();
    }
  });

  it("commits opt-in plain class move in Git worktree with real behavior test when preserving re-export", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsWorkspace(
      {
        "package.json": JSON.stringify(
          {
            name: "plain-class-fixture",
            version: "1.0.0",
            type: "module",
            exports: { ".": "./src/index.ts" },
            scripts: { test: "node test/invoice.test.mjs" },
          },
          null,
          2,
        ),
        "test/invoice.test.mjs": [
          "import assert from 'node:assert/strict';",
          "import fs from 'node:fs';",
          "import path from 'node:path';",
          "const idx = fs.readFileSync(path.resolve('src/index.ts'), 'utf8');",
          "assert.ok(idx.includes('InvoiceCalculator'), 'index must still export InvoiceCalculator');",
          "",
        ].join("\n"),
        "src/index.ts": [
          "/** Plain invoice calculator. */",
          "export class InvoiceCalculator {",
          "  public static readonly DEFAULT_TAX = 0.1;",
          "  constructor(private readonly rate: number = InvoiceCalculator.DEFAULT_TAX) {}",
          "  compute(amount: number): number {",
          "    return amount * (1 + this.rate);",
          "  }",
          "}",
          "",
        ].join("\n"),
        "src/consumer.ts": [
          "import { InvoiceCalculator } from './index.js';",
          "export function calcTotal(amount: number): number {",
          "  return new InvoiceCalculator().compute(amount);",
          "}",
          "",
        ].join("\n"),
      },
      { initGit: true },
    );

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const execAuth = {
      granted: true as const,
      scope: "project_test_execution" as const,
      grantedBy: "test:task12",
      reason: "Verify plain class move behavior in isolated fixture.",
    };

    try {
      // 2) Preserving re-export succeeds and commits cleanly
      const committedRes = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dryRun: false,
        executionAuthorization: execAuth,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/index.ts|class|InvoiceCalculator",
          targetFile: "src/invoiceCalculator.ts",
          preserveReExport: true,
          allowPlainClass: true,
        },
      });
      expect(committedRes.status).toBe("committed");
      expect(git(repoDir, ["rev-parse", "HEAD"])).not.toBe(initialSha);
      expect(fs.readFileSync(path.join(repoDir, "src/invoiceCalculator.ts"), "utf8")).toContain(
        "export class InvoiceCalculator",
      );
      expect(fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8")).toContain(
        'export { InvoiceCalculator } from "./invoiceCalculator.js";',
      );
    } finally {
      await app.dispose();
    }
  });
});
