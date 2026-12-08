import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_SYMBOL_LIST_LIMIT } from "../../../src/modules/analysis/public.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import {
  findTsReferences as findReferences,
  listTsSymbols as listSymbols,
} from "../../helpers/openTsAnalysis.js";

const tempDirs: string[] = [];

function createTempWorkspace(files: Readonly<Record<string, string>>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refact-refs-"));
  tempDirs.push(root);
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2023",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        allowImportingTsExtensions: true,
        noEmit: true,
      },
      include: ["src/**/*.ts"],
    }),
  );
  for (const [relativePath, content] of Object.entries(files)) {
    const abs = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("analysis/symbols and semantic references", () => {
  it("lists top-level declarations across all 5 kinds with pagination and bounds enforcement", async () => {
    const root = createTempWorkspace({
      "src/defs.ts": [
        "export interface TaxInput { amount: number; }",
        "export type TaxRate = number;",
        "export class TaxCalculator {}",
        "export const DEFAULT_RATE: TaxRate = 0.1;",
        "export function computeTax(input: TaxInput): number { return input.amount * DEFAULT_RATE; }",
        "const internalSecret = 42;",
        "export { internalSecret };",
        "function privateHelper(): number { return 1; }",
      ].join("\n"),
    });

    const all = await listSymbols({ targetPath: root });
    expect(all.ok).toBe(true);
    if (!all.ok) return;

    const kinds = new Set(all.value.items.map((item) => item.kind));
    expect(kinds).toEqual(new Set(["function", "class", "interface", "type", "variable"]));
    expect(all.value.total).toBe(7);

    const exportedOnly = await listSymbols({ targetPath: root }, { exportedOnly: true });
    expect(exportedOnly.ok).toBe(true);
    if (!exportedOnly.ok) return;
    expect(exportedOnly.value.total).toBe(6);
    expect(exportedOnly.value.items.some((item) => item.name === "privateHelper")).toBe(false);
    expect(exportedOnly.value.items.some((item) => item.name === "internalSecret")).toBe(true);

    const paged = await listSymbols({ targetPath: root }, { offset: 2, limit: 3 });
    expect(paged.ok).toBe(true);
    if (!paged.ok) return;
    expect(paged.value.items).toHaveLength(3);
    expect(paged.value.hasMore).toBe(true);
    expect(paged.value.items).toEqual(all.value.items.slice(2, 5));

    const badOffset = await listSymbols({ targetPath: root }, { offset: -1 });
    expect(badOffset.ok).toBe(false);
    if (!badOffset.ok) expect(badOffset.error.code).toBe("INVALID_PAGINATION");

    const badLimitZero = await listSymbols({ targetPath: root }, { limit: 0 });
    expect(badLimitZero.ok).toBe(false);
    if (!badLimitZero.ok) expect(badLimitZero.error.code).toBe("INVALID_PAGINATION");

    const badLimitMax = await listSymbols({ targetPath: root }, { limit: MAX_SYMBOL_LIST_LIMIT + 1 });
    expect(badLimitMax.ok).toBe(false);
    if (!badLimitMax.ok) expect(badLimitMax.error.code).toBe("INVALID_PAGINATION");
  });

  it("finds only semantic references, ignores shadowed locals/strings/comments, and classifies import/type/value/export", async () => {
    const root = createTempWorkspace({
      "src/tax.ts": [
        "export interface TaxInput { amount: number; }",
        "export function computeTax(input: TaxInput): number {",
        "  return input.amount * 0.1;",
        "}",
      ].join("\n"),
      "src/consumer.ts": [
        "import { computeTax } from './tax.ts';",
        "import type { TaxInput } from './tax.ts';",
        "",
        "export function runOrder(payload: TaxInput): number {",
        "  // Mention computeTax and TaxInput in comment",
        "  const label = 'computeTax TaxInput';",
        "  void label;",
        "  return computeTax(payload);",
        "}",
        "",
        "export function shadowDecoy(): number {",
        "  const computeTax = 123;",
        "  return computeTax + 1;",
        "}",
      ].join("\n"),
      "src/index.ts": [
        "export { computeTax } from './tax.ts';",
        "export type { TaxInput } from './tax.ts';",
      ].join("\n"),
    });

    const taxFile = createWorkspacePath("src/tax.ts");
    expect(taxFile.ok).toBe(true);
    if (!taxFile.ok) return;

    const listed = await listSymbols({ targetPath: root }, { file: taxFile.value });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;

    const computeTaxSym = listed.value.items.find((item) => item.name === "computeTax");
    const taxInputSym = listed.value.items.find((item) => item.name === "TaxInput");
    expect(computeTaxSym).toBeDefined();
    expect(taxInputSym).toBeDefined();
    if (computeTaxSym === undefined || taxInputSym === undefined) return;

    const fnRefs = await findReferences({ targetPath: root }, { symbolId: computeTaxSym.symbolId });
    expect(fnRefs.ok).toBe(true);
    if (!fnRefs.ok) return;

    // Expected real references to computeTax:
    // 1. src/consumer.ts:1 (import)
    // 2. src/consumer.ts:8 (value call)
    // 3. src/index.ts:1 (export)
    // Must NOT include line 5 (comment), line 6 (string), lines 12-13 (shadowed local variable).
    expect(fnRefs.value.references.map((r) => ({ file: r.file, line: r.position.line, kind: r.kind }))).toEqual([
      { file: "src/consumer.ts", line: 1, kind: "import" },
      { file: "src/consumer.ts", line: 8, kind: "value" },
      { file: "src/index.ts", line: 1, kind: "export" },
    ]);
    expect(fnRefs.value.references.every((r) => r.preview.length > 0)).toBe(true);

    const typeRefs = await findReferences({ targetPath: root }, { symbolId: taxInputSym.symbolId });
    expect(typeRefs.ok).toBe(true);
    if (!typeRefs.ok) return;

    expect(typeRefs.value.references.map((r) => ({ file: r.file, line: r.position.line, kind: r.kind }))).toEqual([
      { file: "src/consumer.ts", line: 2, kind: "import" },
      { file: "src/consumer.ts", line: 4, kind: "type" },
      { file: "src/index.ts", line: 2, kind: "export" },
      { file: "src/tax.ts", line: 2, kind: "type" },
    ]);
  });
});
