import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyTransformPlan, planMoveSymbol } from "../../../src/languages/typescript/transforms/planApplier.js";
import { err, ok } from "../../../src/shared/result.js";

const FIXTURE_ROOT = path.resolve("fixtures/messy-monolith");
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTsWorkspace(files: Record<string, string>, extraCompilerOptions?: Record<string, unknown>): string {
  const dir = createTempDir("refact-m5-neg-");
  const tsconfig = {
    compilerOptions: {
      target: "ES2023",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true,
      ...extraCompilerOptions,
    },
    include: ["src/**/*.ts"],
  };
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig), "utf8");
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("moveSymbol fail-closed rejection matrix", () => {
  it("blocks private dependency on messy-monolith with full dependency chain and never auto-exports", () => {
    const workDir = createTempDir("refact-m5-priv-");
    fs.cpSync(FIXTURE_ROOT, workDir, { recursive: true });
    const beforeGodService = fs.readFileSync(path.join(workDir, "src/godService.ts"), "utf8");

    const res = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/godService.ts|function|calculateOrderTotal",
      targetPath: "src/pricing/calculateOrderTotal.ts",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("PRIVATE_DEPENDENCY_BLOCKED");
      expect(res.error.evidence?.dependencyChain).toEqual(["calculateOrderTotal", "roundCurrency"]);
    }
    expect(fs.readFileSync(path.join(workDir, "src/godService.ts"), "utf8")).toBe(beforeGodService);
  });

  it("traces multi-hop transitive private dependency chains", () => {
    const workDir = createTsWorkspace({
      "src/chain.ts": [
        "function leaf(): number { return 1; }",
        "function middle(): number { return leaf() + 1; }",
        "export function entry(): number { return middle() + 1; }",
      ].join("\n"),
    });

    const res = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/chain.ts|function|entry",
      targetPath: "src/entry.ts",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("PRIVATE_DEPENDENCY_BLOCKED");
      expect(res.error.evidence?.dependencyChain).toEqual(["entry", "middle", "leaf"]);
    }
  });

  it("blocks module-level mutable state reads/writes (let and mutated const collection)", () => {
    const workDir = createTsWorkspace({
      "src/state.ts": [
        "export let counter = 0;",
        "export const items: string[] = [];",
        "export function bump(): number { counter += 1; return counter; }",
        "export function appendItem(v: string): void { items.push(v); }",
      ].join("\n"),
    });

    const resLet = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/state.ts|function|bump",
      targetPath: "src/bump.ts",
    });
    expect(resLet.ok).toBe(false);
    if (!resLet.ok) {
      expect(resLet.error.code).toBe("MODULE_MUTABLE_STATE_BLOCKED");
      expect(resLet.error.evidence?.dependencyChain).toEqual(["bump", "counter"]);
    }

    const resMutateConst = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/state.ts|function|appendItem",
      targetPath: "src/appendItem.ts",
    });
    expect(resMutateConst.ok).toBe(false);
    if (!resMutateConst.ok) {
      expect(resMutateConst.error.code).toBe("MODULE_MUTABLE_STATE_BLOCKED");
      expect(resMutateConst.error.evidence?.dependencyChain).toEqual(["appendItem", "items"]);
    }
  });

  it("rejects unsupported syntax constructs with precise error codes", () => {
    const workDir = createTsWorkspace(
      {
        "src/syntax.ts": [
          "export class Service {}",
          "export default function defaultFn(): void {}",
          "export const multiA = 1, multiB = 2;",
          "export let mutableVar = 1;",
          "export function overloaded(x: string): string;",
          "export function overloaded(x: number): number;",
          "export function overloaded(x: string | number): string | number { return x; }",
          "export interface Merged { a: number }",
          "export interface Merged { b: string }",
          "export declare function ambientFn(): void;",
          "namespace LocalNs { export const v = 1; }",
          "export function usesNs(): number { return LocalNs.v; }",
          "function dec(_target: unknown) {}",
          "export function withDecorator() { @dec class Inner {} return Inner; }",
        ].join("\n"),
      },
      { experimentalDecorators: true },
    );

    const cases: readonly [string, string][] = [
      ["sym:v1|src/syntax.ts|class|Service", "UNSUPPORTED_SYMBOL_KIND"],
      ["sym:v1|src/syntax.ts|function|defaultFn", "UNSUPPORTED_DEFAULT_EXPORT"],
      ["sym:v1|src/syntax.ts|variable|multiA", "UNSUPPORTED_MULTI_DECLARATOR"],
      ["sym:v1|src/syntax.ts|variable|mutableVar", "UNSUPPORTED_VARIABLE_KIND"],
      ["sym:v1|src/syntax.ts|function|overloaded|impl", "UNSUPPORTED_FUNCTION_OVERLOAD"],
      ["sym:v1|src/syntax.ts|interface|Merged|#1", "UNSUPPORTED_DECLARATION_MERGING"],
      ["sym:v1|src/syntax.ts|function|ambientFn", "UNSUPPORTED_AMBIENT_DECLARATION"],
      ["sym:v1|src/syntax.ts|function|usesNs", "UNSUPPORTED_NAMESPACE"],
      ["sym:v1|src/syntax.ts|function|withDecorator", "UNSUPPORTED_DECORATOR"],
    ];

    for (const [symbolId, expectedCode] of cases) {
      const res = planMoveSymbol({
        workspaceRoot: workDir,
        symbolId,
        targetPath: "src/out.ts",
      });
      expect(res.ok, `Expected ${symbolId} to fail with ${expectedCode}`).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe(expectedCode);
      }
    }
  });

  it("rejects position/runtime-sensitive semantics and top-level side effects", () => {
    const workDir = createTsWorkspace({
      "src/runtime.ts": [
        "declare const __dirname: string;",
        "declare function require(id: string): unknown;",
        "export function usesImportMeta(): string { return import.meta.url; }",
        "export function usesDirname(): string { return __dirname; }",
        "export async function usesDynamicImport(p: string): Promise<unknown> { return import(p); }",
        "export function usesRequire(): unknown { return require('fs'); }",
        "export function usesEval(s: string): unknown { return eval(s); }",
        "export function usesNewFunction(): unknown { return new Function('return 1')(); }",
        "export const topLevelAwait = await Promise.resolve(1);",
        "export const impureInit = Math.random();",
      ].join("\n"),
      "src/withSideEffectStmt.ts": [
        "console.log('module loaded');",
        "export function pureFn(): number { return 1; }",
      ].join("\n"),
    });

    const runtimeCases = [
      "sym:v1|src/runtime.ts|function|usesImportMeta",
      "sym:v1|src/runtime.ts|function|usesDirname",
      "sym:v1|src/runtime.ts|function|usesDynamicImport",
      "sym:v1|src/runtime.ts|function|usesRequire",
      "sym:v1|src/runtime.ts|function|usesEval",
      "sym:v1|src/runtime.ts|function|usesNewFunction",
      "sym:v1|src/runtime.ts|variable|topLevelAwait",
    ];
    for (const symbolId of runtimeCases) {
      const res = planMoveSymbol({ workspaceRoot: workDir, symbolId, targetPath: "src/out.ts" });
      expect(res.ok, `Expected ${symbolId} to be blocked`).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("POSITION_SENSITIVE_SEMANTICS_BLOCKED");
      }
    }

    const impureConstRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/runtime.ts|variable|impureInit",
      targetPath: "src/out.ts",
    });
    expect(impureConstRes.ok).toBe(false);
    if (!impureConstRes.ok) {
      expect(impureConstRes.error.code).toBe("TOP_LEVEL_SIDE_EFFECT_BLOCKED");
    }

    const sideEffectStmtRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/withSideEffectStmt.ts|function|pureFn",
      targetPath: "src/out.ts",
    });
    expect(sideEffectStmtRes.ok).toBe(false);
    if (!sideEffectStmtRes.ok) {
      expect(sideEffectStmtRes.error.code).toBe("TOP_LEVEL_SIDE_EFFECT_BLOCKED");
    }
  });

  it("rejects target escape, case conflicts, symbol conflicts, unsafe consumer patterns, and introduced cycles (direct & transitive)", () => {
    const workDir = createTsWorkspace({
      "src/source.ts": [
        "export interface SharedType { readonly v: number; }",
        "export function helperUsingExported(x: SharedType): number { return x.v; }",
        "export function pureFn(): number { return 1; }",
      ].join("\n"),
      "src/existing.ts": [
        "export function pureFn(): number { return 99; }",
      ].join("\n"),
      "src/middle.ts": [
        'import { pureFn } from "./source.js";',
        "export const mid = () => pureFn();",
      ].join("\n"),
      "src/cycleTarget.ts": [
        'import { mid } from "./middle.js";',
        "export const existingInTarget = () => mid();",
      ].join("\n"),
      "src/unsafeNsConsumer.ts": [
        'import * as srcMod from "./source.js";',
        "export const keys = () => Object.keys(srcMod);",
      ].join("\n"),
    });

    const escapeRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/source.ts|function|pureFn",
      targetPath: "../escaped.ts",
    });
    expect(escapeRes.ok).toBe(false);
    if (!escapeRes.ok) {
      expect(escapeRes.error.code).toBe("TARGET_OUTSIDE_WORKSPACE");
    }

    const caseRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/source.ts|function|pureFn",
      targetPath: "src/Existing.ts",
    });
    expect(caseRes.ok).toBe(false);
    if (!caseRes.ok) {
      expect(caseRes.error.code).toBe("CASE_CONFLICT_PATH");
    }

    const conflictRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/source.ts|function|pureFn",
      targetPath: "src/existing.ts",
    });
    expect(conflictRes.ok).toBe(false);
    if (!conflictRes.ok) {
      expect(conflictRes.error.code).toBe("TARGET_SYMBOL_CONFLICT");
    }

    // Direct cycle: source -> target (preserveReExport) + target -> source (SharedType)
    const directCycleRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/source.ts|function|helperUsingExported",
      targetPath: "src/helperMoved.ts",
      preserveReExport: true,
    });
    expect(directCycleRes.ok).toBe(false);
    if (!directCycleRes.ok) {
      expect(directCycleRes.error.code).toBe("CYCLE_INTRODUCED");
      expect(directCycleRes.error.evidence?.dependencyChain).toContain("src/source.ts");
      expect(directCycleRes.error.evidence?.dependencyChain).toContain("src/helperMoved.ts");
    }

    // Transitive cycle: cycleTarget -> middle -> source, moving pureFn with preserveReExport adds source -> cycleTarget
    const transitiveCycleRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/source.ts|function|pureFn",
      targetPath: "src/cycleTarget.ts",
      preserveReExport: true,
    });
    expect(transitiveCycleRes.ok).toBe(false);
    if (!transitiveCycleRes.ok) {
      expect(transitiveCycleRes.error.code).toBe("CYCLE_INTRODUCED");
      expect(transitiveCycleRes.error.evidence?.dependencyChain).toEqual([
        "src/source.ts",
        "src/cycleTarget.ts",
        "src/middle.ts",
        "src/source.ts",
      ]);
    }

    // Unsafe whole-object namespace usage under preserveReExport: false
    const unsafeNsRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/source.ts|function|pureFn",
      targetPath: "src/movedPure.ts",
      preserveReExport: false,
    });
    expect(unsafeNsRes.ok).toBe(false);
    if (!unsafeNsRes.ok) {
      expect(unsafeNsRes.error.code).toBe("UNSAFE_REFERENCE_PATTERN");
    }

    // Unsafe `export *` re-export under preserveReExport: false
    const starDir = createTsWorkspace({
      "src/source.ts": "export function pureFn(): number { return 1; }\n",
      "src/barrel.ts": 'export * from "./source.js";\n',
    });
    const starRes = planMoveSymbol({
      workspaceRoot: starDir,
      symbolId: "sym:v1|src/source.ts|function|pureFn",
      targetPath: "src/movedPure.ts",
      preserveReExport: false,
    });
    expect(starRes.ok).toBe(false);
    if (!starRes.ok) {
      expect(starRes.error.code).toBe("UNSAFE_REFERENCE_PATTERN");
    }
  });

  it("rejects stale sourceFingerprint, stale/tampered planFingerprint, write exceptions, and post-write syntax corruption", () => {
    const workDir = createTsWorkspace({
      "src/a.ts": "export function alpha(): number { return 1; }\n",
    });

    const staleSource = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/a.ts|function|alpha",
      targetPath: "src/b.ts",
      expectedSourceFingerprint: "0000000000000000",
    });
    expect(staleSource.ok).toBe(false);
    if (!staleSource.ok) {
      expect(staleSource.error.code).toBe("STALE_SOURCE_FINGERPRINT");
    }

    const planResult = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/a.ts|function|alpha",
      targetPath: "src/b.ts",
    });
    expect(planResult.ok).toBe(true);
    if (!planResult.ok) {
      return;
    }
    const plan = planResult.value;

    // Tampered planFingerprint
    const tampered = applyTransformPlan({
      workspaceRoot: workDir,
      plan: { ...plan, planFingerprint: "tampered-fingerprint" },
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) {
      expect(tampered.error.code).toBe("STALE_PLAN_FINGERPRINT");
    }

    // Simulated write failure on 2nd file: must report FS_WRITE_FAILED with exact writtenFilesBeforeFailure
    let writeCount = 0;
    const writeFailResult = applyTransformPlan({
      workspaceRoot: workDir,
      plan,
      fileWriter: {
        writeFile: () => {
          writeCount += 1;
          if (writeCount === 2) {
            return err({ code: "ENOSPC", message: "Simulated disk full error" });
          }
          return ok(undefined);
        },
      },
    });
    expect(writeFailResult.ok).toBe(false);
    if (!writeFailResult.ok) {
      expect(writeFailResult.error.code).toBe("FS_WRITE_FAILED");
      expect(writeFailResult.error.evidence?.writtenFilesBeforeFailure).toEqual(["src/a.ts"]);
    }

    // Simulated post-write parse failure (corrupted content written to disk)
    const parseFailResult = applyTransformPlan({
      workspaceRoot: workDir,
      plan,
      fileWriter: {
        writeFile: (workspacePath) => {
          const abs = path.join(workDir, workspacePath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, "export function broken( { ;;;", "utf8");
          return ok(undefined);
        },
      },
    });
    expect(parseFailResult.ok).toBe(false);
    if (!parseFailResult.ok) {
      expect(parseFailResult.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(parseFailResult.error.evidence?.syntaxErrors?.length).toBeGreaterThan(0);
    }

    // On-disk drift after planning -> STALE_PLAN_FINGERPRINT
    const drifted = applyTransformPlan({
      workspaceRoot: workDir,
      plan,
    });
    expect(drifted.ok).toBe(false);
    if (!drifted.ok) {
      expect(drifted.error.code).toBe("STALE_PLAN_FINGERPRINT");
    }
  });

  it("rolls back locally written files on mid-write failure or POST_WRITE_PARSE_FAILED with sanitized rollback warnings", () => {
    const initialA = "export function alpha(): number {\r\n  return 1;\r\n}\r\n";
    const workDir = createTsWorkspace({
      "src/a.ts": initialA,
    });

    const planRes = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/a.ts|function|alpha",
      targetPath: "src/sub/b.ts",
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) {
      return;
    }
    const plan = planRes.value;

    // Case 1: Real write succeeds for 1st file, fails on 2nd file -> 1st file restored byte-for-byte
    let writeCalls = 0;
    const midFail = applyTransformPlan({
      workspaceRoot: workDir,
      plan,
      fileWriter: {
        writeFile: (workspacePath, content) => {
          writeCalls += 1;
          if (writeCalls === 2) {
            return err({ code: "ENOSPC", message: "Simulated disk full on second write" });
          }
          const abs = path.join(workDir, workspacePath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, content, "utf8");
          return ok(undefined);
        },
      },
    });
    expect(midFail.ok).toBe(false);
    if (!midFail.ok) {
      expect(midFail.error.code).toBe("FS_WRITE_FAILED");
      expect(midFail.error.evidence?.writtenFilesBeforeFailure).toEqual(["src/a.ts"]);
      expect(midFail.error.evidence?.localRollbackWarnings).toBeUndefined();
    }
    expect(fs.readFileSync(path.join(workDir, "src/a.ts"), "utf8")).toBe(initialA);
    expect(fs.existsSync(path.join(workDir, "src/sub/b.ts"))).toBe(false);

    // Case 2: Post-write syntax failure -> modified file restored, created file removed, parent dir kept
    let corruptInjected = false;
    const syntaxFail = applyTransformPlan({
      workspaceRoot: workDir,
      plan,
      fileWriter: {
        writeFile: (workspacePath, content) => {
          const abs = path.join(workDir, workspacePath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          if (workspacePath === "src/sub/b.ts" && !corruptInjected) {
            corruptInjected = true;
            fs.writeFileSync(abs, "export function broken( { ;;;", "utf8");
          } else {
            fs.writeFileSync(abs, content, "utf8");
          }
          return ok(undefined);
        },
      },
    });
    expect(syntaxFail.ok).toBe(false);
    if (!syntaxFail.ok) {
      expect(syntaxFail.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(syntaxFail.error.evidence?.localRollbackWarnings).toBeUndefined();
    }
    expect(fs.readFileSync(path.join(workDir, "src/a.ts"), "utf8")).toBe(initialA);
    expect(fs.existsSync(path.join(workDir, "src/sub/b.ts"))).toBe(false);
    expect(fs.existsSync(path.join(workDir, "src/sub"))).toBe(true);

    // Case 3: Rollback write itself fails with raw host path -> primary error preserved & warning sanitized
    let attempt = 0;
    const rollbackWarn = applyTransformPlan({
      workspaceRoot: workDir,
      plan,
      fileWriter: {
        writeFile: (workspacePath, content) => {
          attempt += 1;
          if (attempt === 1) {
            const abs = path.join(workDir, workspacePath);
            fs.writeFileSync(abs, content, "utf8");
            return ok(undefined);
          }
          if (attempt === 2) {
            return err({ code: "ENOSPC", message: "Second write failed" });
          }
          return err({
            code: "EPERM",
            message: `EPERM: operation not permitted, open '${path.join(workDir, workspacePath)}'`,
          });
        },
      },
    });
    expect(rollbackWarn.ok).toBe(false);
    if (!rollbackWarn.ok) {
      expect(rollbackWarn.error.code).toBe("FS_WRITE_FAILED");
      expect(rollbackWarn.error.evidence?.localRollbackWarnings).toEqual([
        "Local rollback failed to restore 'src/a.ts' [EPERM].",
      ]);
      expect(rollbackWarn.error.evidence?.localRollbackWarnings?.[0]).not.toContain(workDir);
    }
  });
});
