import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import { extractTsRefactorSlice as extractRefactorSlice } from "../../helpers/openTsAnalysis.js";

const tempDirs: string[] = [];

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function makeTempProject(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-m14-slice-"));
  tempDirs.push(dir);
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
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("extractRefactorSlice (module integration)", () => {
  it("extracts clusters, mutable state bottlenecks, cycle break hints, export_star consumers, tsconfig paths, and outside-tsconfig related tests without host path or source leaks", async () => {
    const root = makeTempProject({
      "tsconfig.json": JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            baseUrl: ".",
            paths: {
              "@/*": ["src/*"],
            },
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
      "src/monolith.ts": [
        'import { formatPeerTag } from "./peerCycle.ts";',
        "",
        "export interface OrderPayload { readonly id: string; readonly amount: number; }",
        "",
        "const auditLog: string[] = [];",
        "let activeCounter = 0;",
        "",
        "function sharedFormat(tag: string): string {",
        "  return `[${tag}]`;",
        "}",
        "",
        "function calcTax(amount: number): number {",
        "  return Math.round(amount * 0.1);",
        "}",
        "",
        "export function processOrder(payload: OrderPayload): string {",
        "  activeCounter += 1;",
        "  auditLog.push(payload.id);",
        "  const tax = calcTax(payload.amount);",
        "  return `${sharedFormat(formatPeerTag(payload.id))}:${payload.amount + tax}:${activeCounter}`;",
        "}",
        "",
        "function normalizeReason(reason: string): string {",
        "  return reason.trim().toLowerCase();",
        "}",
        "",
        "export function cancelOrder(id: string, reason: string): string {",
        "  auditLog.push(`cancel:${id}`);",
        "  return `${sharedFormat(id)}:${normalizeReason(reason)}`;",
        "}",
        "",
      ].join("\n"),
      "src/peerCycle.ts": [
        'import type { OrderPayload } from "@/monolith.ts";',
        "",
        "export function formatPeerTag(id: string): string {",
        "  return id.toUpperCase();",
        "}",
        "",
        "export function summarizePayload(p: OrderPayload): string {",
        "  return `${p.id}=${p.amount}`;",
        "}",
        "",
      ].join("\n"),
      "src/barrel.ts": 'export * from "./monolith.ts";\n',
      "src/consumerA.ts": 'import { processOrder } from "./monolith.ts";\nexport const runA = () => processOrder({ id: "1", amount: 10 });\n',
      "src/consumerB.ts": 'import * as mono from "./monolith.ts";\nexport const runB = () => mono.cancelOrder("1", "oops");\n',
      "tests/characterization.test.ts": [
        'import { processOrder } from "../src/barrel.ts";',
        'export const check = () => processOrder({ id: "x", amount: 50 });',
        "",
      ].join("\n"),
    });

    const result = await extractRefactorSlice(
      { targetPath: root },
      { file: wp("src/monolith.ts"), maxConsumers: 2 },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const report = result.value;

    // tsconfig paths & baseUrl normalized cleanly without absolute host path
    expect(report.tsconfigSummary?.baseUrl).toBe(".");
    expect(report.tsconfigSummary?.paths).toEqual({ "@/*": ["src/*"] });
    expect(report.projectConfigSummary.languageId).toBe("typescript");

    // mutable state & shared private helper bottlenecks detected
    const bottleneckNames = report.advice.sharedStateBottlenecks.map((b) => b.name);
    expect(bottleneckNames).toContain("activeCounter");
    expect(bottleneckNames).toContain("auditLog");
    expect(bottleneckNames).toContain("sharedFormat");

    // clusters detected with exclusive private helpers
    const clusterHelperNames = report.advice.cohesiveClusters.flatMap((c) => c.exclusivePrivateHelperNames);
    expect(clusterHelperNames).toContain("calcTax");
    expect(clusterHelperNames).toContain("normalizeReason");

    // cycle break hint prefers type-only edge from peerCycle -> monolith
    expect(report.advice.cycleBreakHints).toHaveLength(1);
    expect(report.advice.cycleBreakHints[0]?.edgeKind).toBe("type-only");
    expect(report.advice.cycleBreakHints[0]?.symbolsToExtract).toContain("OrderPayload");

    // external consumers truncated honestly at maxConsumers=2 (4 total: barrel, consumerA, consumerB, peerCycle)
    expect(report.externalConsumers.totalConsumers).toBe(4);
    expect(report.externalConsumers.truncated).toBe(true);
    expect(report.externalConsumers.items).toHaveLength(2);
    expect(report.externalConsumers.items[0]?.file).toBe("src/barrel.ts");
    expect(report.externalConsumers.items[0]?.importModes).toContain("export_star");

    // outside-tsconfig test discovered via barrel 2-hop resolution
    expect(report.relatedTestFiles).toEqual(["tests/characterization.test.ts"]);

    // zero host absolute path or source code body leakage
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(root);
    expect(serialized).not.toContain(root.replaceAll("\\", "/"));
    expect(serialized).not.toContain("Math.round(amount * 0.1)");
  });

  it("rejects missing file, mismatched symbolId, and invalid maxConsumers fail-closed", async () => {
    const root = makeTempProject({
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src/**/*.ts"] }),
      "src/a.ts": "export function alpha(): number { return 1; }\n",
      "src/b.ts": "export function beta(): number { return 2; }\n",
    });

    const missing = await extractRefactorSlice({ targetPath: root }, { file: wp("src/missing.ts") });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("FILE_NOT_IN_PROJECT");

    const badLimit = await extractRefactorSlice({ targetPath: root }, { file: wp("src/a.ts"), maxConsumers: 0 });
    expect(badLimit.ok).toBe(false);
    if (!badLimit.ok) expect(badLimit.error.code).toBe("INVALID_SLICE_LIMIT");

    const mismatch = await extractRefactorSlice(
      { targetPath: root },
      { file: wp("src/a.ts"), symbolId: "sym:v1|src/b.ts|function|beta" },
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe("SYMBOL_NOT_FOUND");
  });
});
