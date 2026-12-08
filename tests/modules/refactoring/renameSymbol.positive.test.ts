import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyTransformPlan,
  planRenameSymbol,
} from "../../../src/languages/typescript/transforms/planApplier.js";

const tempDirs: string[] = [];

function createTempWorkspace(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-rename-pos-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

function runTscNoEmit(workspaceDir: string): void {
  const tscBin = path.resolve(
    process.cwd(),
    "node_modules",
    "typescript",
    "bin",
    "tsc",
  );
  execFileSync(process.execPath, [tscBin, "--noEmit", "-p", path.join(workspaceDir, "tsconfig.json")], {
    stdio: "pipe",
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("renameSymbol positive semantic transformations", () => {
  it("renames a symbol across files while preserving aliases, shorthand properties, namespace destructuring, comments, strings, local variables, and untouched files", () => {
    const workspace = createTempWorkspace({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/math.ts": [
        "// Documentation mentioning computeTax should stay untouched.",
        "/* Block comment referencing computeTax should stay untouched. */",
        "export function computeTax(amount: number): number {",
        '  const label = "computeTax";',
        "  return amount * 0.1 + label.length - label.length;",
        "}",
        "export const registry = { computeTax };",
        "export function unrelatedLocal(): number {",
        "  const computeTax = 42;",
        "  return computeTax;",
        "}",
        "",
      ].join("\n"),
      "src/consumer.ts": [
        'import { computeTax } from "./math.js";',
        'import { computeTax as aliasedTax } from "./math.js";',
        'import * as mathNs from "./math.js";',
        "",
        "export function runAll(v: number): number {",
        "  const { computeTax: destructured } = mathNs;",
        "  const shorthandObj = { computeTax };",
        "  const fromNs = (() => {",
        "    const { computeTax } = mathNs;",
        "    return computeTax(v);",
        "  })();",
        '  const tag = `computeTax:${String(shorthandObj.computeTax(v))}`;',
        "  return computeTax(v) + aliasedTax(v) + mathNs.computeTax(v) + destructured(v) + fromNs + tag.length;",
        "}",
        "",
      ].join("\n"),
      "src/reexporter.ts": [
        'export { computeTax } from "./math.js";',
        'export { computeTax as publicTaxFn } from "./math.js";',
        "",
      ].join("\n"),
      "src/untouched.ts": [
        "export function helper(): string {",
        '  return "computeTax";',
        "}",
        "",
      ].join("\n"),
    });

    const untouchedBefore = fs.readFileSync(path.join(workspace, "src/untouched.ts"));

    const planResult = planRenameSymbol({
      workspaceRoot: workspace,
      symbolId: "sym:v1|src/math.ts|function|computeTax",
      newName: "calculateRegionalTax",
    });
    expect(planResult.ok).toBe(true);
    if (!planResult.ok) {
      return;
    }

    const plan = planResult.value;
    expect(plan.operation).toBe("renameSymbol");
    expect(plan.symbolName).toBe("computeTax");
    expect(plan.newName).toBe("calculateRegionalTax");
    expect(plan.newSymbolId).toBe("sym:v1|src/math.ts|function|calculateRegionalTax");
    expect(plan.affectsPublicApi).toBe(false);
    expect(plan.edits.some((e) => e.kind === "shorthand-property")).toBe(true);
    expect(plan.edits.some((e) => e.kind === "binding-element")).toBe(true);
    expect(plan.edits.some((e) => e.kind === "import-specifier")).toBe(true);
    expect(plan.edits.some((e) => e.kind === "export-specifier")).toBe(true);
    expect(plan.edits.some((e) => e.kind === "namespace-member")).toBe(true);

    const applyResult = applyTransformPlan({ workspaceRoot: workspace, plan });
    expect(applyResult.ok).toBe(true);
    if (!applyResult.ok) {
      return;
    }

    expect(applyResult.value.operation).toBe("renameSymbol");
    expect(applyResult.value.syntaxVerified).toBe(true);
    expect(applyResult.value.untouchedFilesCount).toBe(1);

    const mathAfter = fs.readFileSync(path.join(workspace, "src/math.ts"), "utf8");
    expect(mathAfter).toContain("// Documentation mentioning computeTax should stay untouched.");
    expect(mathAfter).toContain("/* Block comment referencing computeTax should stay untouched. */");
    expect(mathAfter).toContain("export function calculateRegionalTax(amount: number): number");
    expect(mathAfter).toContain('const label = "computeTax";');
    expect(mathAfter).toContain("export const registry = { computeTax: calculateRegionalTax };");
    expect(mathAfter).toContain("const computeTax = 42;\n  return computeTax;");

    const consumerAfter = fs.readFileSync(path.join(workspace, "src/consumer.ts"), "utf8");
    expect(consumerAfter).toContain('import { calculateRegionalTax } from "./math.js";');
    expect(consumerAfter).toContain('import { calculateRegionalTax as aliasedTax } from "./math.js";');
    expect(consumerAfter).toContain("const { calculateRegionalTax: destructured } = mathNs;");
    expect(consumerAfter).toContain("const shorthandObj = { computeTax: calculateRegionalTax };");
    expect(consumerAfter).toContain("const { calculateRegionalTax: computeTax } = mathNs;");
    expect(consumerAfter).toContain("return computeTax(v);");
    expect(consumerAfter).toContain("mathNs.calculateRegionalTax(v)");
    expect(consumerAfter).toContain("aliasedTax(v)");
    expect(consumerAfter).toContain("`computeTax:${String(shorthandObj.computeTax(v))}`");

    const reexporterAfter = fs.readFileSync(path.join(workspace, "src/reexporter.ts"), "utf8");
    expect(reexporterAfter).toContain(
      'export { calculateRegionalTax as computeTax } from "./math.js";',
    );
    expect(reexporterAfter).toContain(
      'export { calculateRegionalTax as publicTaxFn } from "./math.js";',
    );

    const untouchedAfter = fs.readFileSync(path.join(workspace, "src/untouched.ts"));
    expect(untouchedAfter.equals(untouchedBefore)).toBe(true);

    // Real TypeScript compiler verification on rewritten workspace
    runTscNoEmit(workspace);
  });

  it("supports renaming classes, interfaces, type aliases, and mutable let variables semantically", () => {
    const workspace = createTempWorkspace({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/models.ts": [
        "export interface OldRecord { readonly id: string; }",
        "export type OldAlias = OldRecord & { readonly active: boolean };",
        "export class OldService {",
        "  format(item: OldAlias): string { return item.id; }",
        "}",
        "export let oldCounter = 0;",
        "export function bump(): number { oldCounter += 1; return oldCounter; }",
        "",
      ].join("\n"),
      "src/useModels.ts": [
        'import { OldService, oldCounter } from "./models.js";',
        'import type { OldAlias, OldRecord } from "./models.js";',
        "",
        "export function run(rec: OldRecord): string {",
        "  const item: OldAlias = { ...rec, active: oldCounter >= 0 };",
        "  return new OldService().format(item);",
        "}",
        "",
      ].join("\n"),
    });

    const renames = [
      { symbolId: "sym:v1|src/models.ts|interface|OldRecord", newName: "EntityRecord" },
      { symbolId: "sym:v1|src/models.ts|type|OldAlias", newName: "ActiveEntity" },
      { symbolId: "sym:v1|src/models.ts|class|OldService", newName: "EntityService" },
      { symbolId: "sym:v1|src/models.ts|variable|oldCounter", newName: "invocationCount" },
    ] as const;

    for (const item of renames) {
      const plan = planRenameSymbol({
        workspaceRoot: workspace,
        symbolId: item.symbolId,
        newName: item.newName,
      });
      expect(plan.ok).toBe(true);
      if (!plan.ok) {
        return;
      }
      const applied = applyTransformPlan({ workspaceRoot: workspace, plan: plan.value });
      expect(applied.ok).toBe(true);
    }

    const useModelsAfter = fs.readFileSync(path.join(workspace, "src/useModels.ts"), "utf8");
    expect(useModelsAfter).toContain('import { EntityService, invocationCount } from "./models.js";');
    expect(useModelsAfter).toContain('import type { ActiveEntity, EntityRecord } from "./models.js";');
    runTscNoEmit(workspace);
  });
});
