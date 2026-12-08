import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import { openManagedTsProject } from "../../../src/languages/typescript/runtime/managedTsProject.js";
import {
  extractProjectSymbols,
  resolveSymbolDeclaration,
} from "../../../src/languages/typescript/runtime/symbolRegistry.js";

const tempDirs: string[] = [];

function createTempProject(files: Readonly<Record<string, string>>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refact-sym-"));
  tempDirs.push(root);
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2023",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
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

describe("platform/ts-project/symbolRegistry", () => {
  it("keeps SymbolIds completely invariant when line numbers shift via blank lines and comments", () => {
    const originalSource = [
      "export function parse(value: string): number;",
      "export function parse(value: number): string;",
      "export function parse(value: string | number): string | number {",
      "  return typeof value === 'string' ? value.length : String(value);",
      "}",
      "export interface Config { host: string; }",
      "export interface Config { port: number; }",
      "export const Config = { host: 'localhost', port: 8080 };",
      "export type ServiceId = string;",
      "export class Runner {}",
    ].join("\n");

    const shiftedSource = [
      "// Leading comment",
      "",
      "/* Block comment shifting every declaration downward */",
      "",
      "export function parse(/* inline comment */ value: string): number;",
      "",
      "// Between overloads",
      "export function parse(value: number): string;",
      "",
      "export function parse(value: string | number): string | number {",
      "  return typeof value === 'string' ? value.length : String(value);",
      "}",
      "",
      "export interface Config { host: string; }",
      "",
      "export interface Config { port: number; }",
      "",
      "export const Config = { host: 'localhost', port: 8080 };",
      "",
      "export type ServiceId = string;",
      "",
      "export class Runner {}",
    ].join("\n");

    const rootA = createTempProject({
      "src/sample.ts": originalSource,
      "src/anonFn.ts": "export default function () { return 1; }\n",
      "src/anonExpr.ts": "export default { version: 1 };\n",
    });
    const rootB = createTempProject({
      "src/sample.ts": shiftedSource,
      "src/anonFn.ts": "\n\n// shifted\nexport default function () { return 1; }\n",
      "src/anonExpr.ts": "\n/* shifted */\nexport default { version: 1 };\n",
    });

    const bA = createWorkspaceBoundary(rootA);
    const bB = createWorkspaceBoundary(rootB);
    expect(bA.ok && bB.ok).toBe(true);
    if (!bA.ok || !bB.ok) return;

    const pA = openManagedTsProject({ boundary: bA.value });
    const pB = openManagedTsProject({ boundary: bB.value });
    expect(pA.ok && pB.ok).toBe(true);
    if (!pA.ok || !pB.ok) return;

    try {
      const symsA = extractProjectSymbols(pA.value);
      const symsB = extractProjectSymbols(pB.value);

      const idsA = symsA.map((s) => s.symbolId);
      const idsB = symsB.map((s) => s.symbolId);

      // Zero collisions: every extracted symbol has a unique SymbolId.
      expect(new Set(idsA).size).toBe(idsA.length);
      // Shifting lines does not change a single SymbolId.
      expect(idsB).toEqual(idsA);
      // Verify lines actually shifted!
      expect(symsB[0]?.position.line).toBeGreaterThan(symsA[0]?.position.line ?? 0);

      // Overloads produce 3 distinct ids: 2 ov:<hash8> + 1 impl.
      const parseSymbols = symsA.filter((s) => s.name === "parse");
      expect(parseSymbols).toHaveLength(3);
      expect(parseSymbols.filter((s) => s.symbolId.includes("|ov:")).length).toBe(2);
      expect(parseSymbols.filter((s) => s.symbolId.endsWith("|impl")).length).toBe(1);

      // Merged interfaces & same-name variable do not collide.
      const configSymbols = symsA.filter((s) => s.name === "Config");
      expect(configSymbols).toHaveLength(3);
      expect(configSymbols.filter((s) => s.kind === "interface")).toHaveLength(2);
      expect(configSymbols.filter((s) => s.kind === "variable")).toHaveLength(1);

      // Anonymous default exports are indexed with <default>.
      const anonDefaults = symsA.filter((s) => s.name === "<default>");
      expect(anonDefaults).toHaveLength(2);
      expect(anonDefaults.every((s) => s.isDefaultExport && s.isExported)).toBe(true);

      // Every SymbolId round-trips via resolveSymbolDeclaration.
      for (const sym of symsA) {
        const resolved = resolveSymbolDeclaration(pA.value, sym.symbolId);
        expect(resolved.ok).toBe(true);
        if (resolved.ok) {
          expect(resolved.value.symbolId).toBe(sym.symbolId);
          expect(resolved.value.position).toEqual(sym.position);
        }
      }
    } finally {
      pA.value.dispose();
      pB.value.dispose();
    }
  });

  it("returns INVALID_SYMBOL_ID and SYMBOL_NOT_FOUND for invalid or missing lookups", () => {
    const root = createTempProject({
      "src/only.ts": "export const alpha = 1;\n",
    });
    const boundary = createWorkspaceBoundary(root);
    expect(boundary.ok).toBe(true);
    if (!boundary.ok) return;

    const opened = openManagedTsProject({ boundary: boundary.value });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    try {
      const invalid = resolveSymbolDeclaration(opened.value, "bad-id");
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.error.code).toBe("INVALID_SYMBOL_ID");
      }

      const missingFile = resolveSymbolDeclaration(
        opened.value,
        "sym:v1|src/missing.ts|variable|alpha",
      );
      expect(missingFile.ok).toBe(false);
      if (!missingFile.ok) {
        expect(missingFile.error.code).toBe("SYMBOL_NOT_FOUND");
      }

      const missingSymbol = resolveSymbolDeclaration(
        opened.value,
        "sym:v1|src/only.ts|variable|beta",
      );
      expect(missingSymbol.ok).toBe(false);
      if (!missingSymbol.ok) {
        expect(missingSymbol.error.code).toBe("SYMBOL_NOT_FOUND");
      }
    } finally {
      opened.value.dispose();
    }
  });
});
