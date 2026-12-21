import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiSnapshot,
} from "../../../src/languages/contracts/public.js";
import { createTypeScriptLanguageAdapter } from "../../../src/languages/typescript/public.js";
import { diffPublicApiSnapshots, runPublicApiGate } from "../../../src/modules/verification/public.js";
import { computeProjectUnitConfigFingerprint } from "../../../src/workflows/shared/analysisSnapshotCachePort.js";
import { ok } from "../../../src/shared/result.js";

/**
 * Task 04 (plan slice 29.2) acceptance evidence for the TypeScript comparison
 * representation: the canonical value must be derived from the `ts.Type` graph,
 * must be equivalence-preserving for order-insensitive structures only, and must
 * refuse instead of guessing when a traversal budget is exhausted.
 */

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeIndexProject(indexSource: string): string {
  const dir = makeTempDir("fasc-ts-identity-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
      },
      include: ["src/**/*.ts"],
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"ts-identity","type":"module"}', "utf8");
  fs.writeFileSync(path.join(dir, "src", "index.ts"), indexSource, "utf8");
  return dir;
}

async function captureIndexSnapshot(indexSource: string): Promise<UnifiedPublicApiSnapshot> {
  const workspaceRootAbs = writeIndexProject(indexSource);
  const adapter = createTypeScriptLanguageAdapter();
  const detected = await adapter.detector.detectProjects({ workspaceRootAbs });
  expect(detected.ok, JSON.stringify(detected)).toBe(true);
  if (!detected.ok) throw new Error("unreachable");
  const projectUnit = detected.value[0];
  if (projectUnit === undefined) throw new Error("detector returned zero project units");
  const opened = await adapter.analysis.openSession({ workspaceRootAbs, projectUnit });
  expect(opened.ok, JSON.stringify(opened)).toBe(true);
  if (!opened.ok) throw new Error("unreachable");
  try {
    const snapshot = await opened.value.capturePublicApi();
    expect(snapshot.ok, JSON.stringify(snapshot)).toBe(true);
    if (!snapshot.ok) throw new Error("unreachable");
    expect(snapshot.value.identityVersion).toBe("ts-identity-1.2");
    return snapshot.value;
  } finally {
    await opened.value.dispose();
  }
}

async function captureIndexExports(
  indexSource: string,
): Promise<ReadonlyMap<string, UnifiedPublicApiExportEntry>> {
  const snapshot = await captureIndexSnapshot(indexSource);
  return new Map(snapshot.exports.map((entry) => [entry.name, entry]));
}

function comparisonOf(
  entries: ReadonlyMap<string, UnifiedPublicApiExportEntry>,
  name: string,
): string | null {
  const entry = entries.get(name);
  expect(entry, `export '${name}' must be present`).toBeDefined();
  return entry === undefined ? null : entry.comparisonSignature;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("TypeScript public API comparison representation (task 04 / slice 29.2)", () => {
  it("treats a union member reorder as equivalent and a real union member addition as a change", async () => {
    const before = await captureIndexExports(
      'export declare function pick(): "win" | "lose" | "flee";\n',
    );
    const reordered = await captureIndexExports(
      'export declare function pick(): "flee" | "lose" | "win";\n',
    );
    const widened = await captureIndexExports(
      'export declare function pick(): "win" | "lose" | "flee" | "draw";\n',
    );

    expect(comparisonOf(before, "pick")).not.toBeNull();
    expect(comparisonOf(reordered, "pick")).toBe(comparisonOf(before, "pick"));
    expect(comparisonOf(widened, "pick")).not.toBe(comparisonOf(before, "pick"));
  });

  it("keeps intersections, tuples and overload lists order-sensitive", async () => {
    const before = await captureIndexExports(
      [
        "export declare function cross(value: { a: 1 } & { b: 2 }): void;",
        "export declare function pair(value: [number, string]): void;",
        "export interface Overloaded {",
        "  (value: number): number;",
        "  (value: string): string;",
        "}",
        "",
      ].join("\n"),
    );
    const after = await captureIndexExports(
      [
        "export declare function cross(value: { b: 2 } & { a: 1 }): void;",
        "export declare function pair(value: [string, number]): void;",
        "export interface Overloaded {",
        "  (value: string): string;",
        "  (value: number): number;",
        "}",
        "",
      ].join("\n"),
    );

    expect(comparisonOf(after, "cross")).not.toBe(comparisonOf(before, "cross"));
    expect(comparisonOf(after, "pair")).not.toBe(comparisonOf(before, "pair"));
    expect(comparisonOf(after, "Overloaded")).not.toBe(comparisonOf(before, "Overloaded"));
  });

  it("preserves optionality, readonly-ness and string literal text", async () => {
    const before = await captureIndexExports(
      [
        "export interface Shape {",
        "  readonly id: string;",
        "  label?: string;",
        "  kind: \"circle\";",
        "}",
        "",
      ].join("\n"),
    );
    const optionalDropped = await captureIndexExports(
      [
        "export interface Shape {",
        "  readonly id: string;",
        "  label: string;",
        "  kind: \"circle\";",
        "}",
        "",
      ].join("\n"),
    );
    const readonlyDropped = await captureIndexExports(
      [
        "export interface Shape {",
        "  id: string;",
        "  label?: string;",
        "  kind: \"circle\";",
        "}",
        "",
      ].join("\n"),
    );
    const literalChanged = await captureIndexExports(
      [
        "export interface Shape {",
        "  readonly id: string;",
        "  label?: string;",
        "  kind: \"square\";",
        "}",
        "",
      ].join("\n"),
    );

    expect(comparisonOf(before, "Shape")).not.toBeNull();
    expect(comparisonOf(optionalDropped, "Shape")).not.toBe(comparisonOf(before, "Shape"));
    expect(comparisonOf(readonlyDropped, "Shape")).not.toBe(comparisonOf(before, "Shape"));
    expect(comparisonOf(literalChanged, "Shape")).not.toBe(comparisonOf(before, "Shape"));
  });

  it("orders object properties deterministically regardless of declaration order", async () => {
    const before = await captureIndexExports(
      "export interface Point { x: number; y: number; z: number }\n",
    );
    const shuffled = await captureIndexExports(
      "export interface Point { z: number; y: number; x: number }\n",
    );
    expect(comparisonOf(shuffled, "Point")).toBe(comparisonOf(before, "Point"));
  });

  it("returns an explicit indeterminate reason instead of a best-effort string when the depth budget is exhausted", async () => {
    const levels = 80;
    const declarations: string[] = ["export interface L0 { value: number }"];
    for (let i = 1; i <= levels; i += 1) {
      declarations.push(`export interface L${String(i)} { next: L${String(i - 1)} }`);
    }
    declarations.push(`export declare const deep: L${String(levels)};`);

    const entries = await captureIndexExports(`${declarations.join("\n")}\n`);
    const deep = entries.get("deep");
    expect(deep).toBeDefined();
    expect(deep?.comparisonSignature).toBeNull();
    expect(deep?.comparisonIndeterminateReason).toContain("depth budget");
  });

  it("distinguishes readonly tuples, optional tuple elements, rest elements and readonly arrays (B2)", async () => {
    const base = await captureIndexExports(
      [
        "export declare const mutableTuple: [string, number];",
        "export declare const optionalTuple: [string, number?];",
        "export declare const restTuple: [string, ...number[]];",
        "export declare const mutableArray: string[];",
        "export declare const readonlyArrayAlias: ReadonlyArray<string>;",
        'export declare function unionFn(): "a" | "b";',
        "",
      ].join("\n"),
    );
    const mutated = await captureIndexExports(
      [
        "export declare const mutableTuple: readonly [string, number];",
        "export declare const optionalTuple: [string, number | undefined];",
        "export declare const restTuple: [string, number];",
        "export declare const mutableArray: readonly string[];",
        "export declare const readonlyArrayAlias: readonly string[];",
        'export declare function unionFn(): "b" | "a";',
        "",
      ].join("\n"),
    );
    const same = await captureIndexExports(
      [
        "export declare const mutableTuple: [string, number];",
        "export declare const optionalTuple: [string, number?];",
        "export declare const restTuple: [string, ...number[]];",
        "export declare const mutableArray: string[];",
        "",
      ].join("\n"),
    );

    // Non-equivalent mutations MUST NOT silently compare equal.
    expect(comparisonOf(mutated, "mutableTuple")).not.toBe(comparisonOf(base, "mutableTuple"));
    expect(comparisonOf(mutated, "optionalTuple")).not.toBe(comparisonOf(base, "optionalTuple"));
    expect(comparisonOf(mutated, "restTuple")).not.toBe(comparisonOf(base, "restTuple"));
    expect(comparisonOf(mutated, "mutableArray")).not.toBe(comparisonOf(base, "mutableArray"));

    // Equivalent forms MUST compare equal.
    expect(comparisonOf(mutated, "readonlyArrayAlias")).toBe(comparisonOf(base, "readonlyArrayAlias"));
    expect(comparisonOf(mutated, "unionFn")).toBe(comparisonOf(base, "unionFn"));
    expect(comparisonOf(same, "mutableTuple")).toBe(comparisonOf(base, "mutableTuple"));
    expect(comparisonOf(same, "optionalTuple")).toBe(comparisonOf(base, "optionalTuple"));
    expect(comparisonOf(same, "restTuple")).toBe(comparisonOf(base, "restTuple"));
    expect(comparisonOf(same, "mutableArray")).toBe(comparisonOf(base, "mutableArray"));
  });

  it("blocks tuple/readonly-array mutations in PublicApiGate, rejects ts-identity-1.1 vs 1.2, and invalidates cache keys (B2)", async () => {
    const baseline = await captureIndexSnapshot(
      [
        "export declare const mutableTuple: [string, number];",
        "export declare const optionalTuple: [string, number?];",
        "export declare const restTuple: [string, ...number[]];",
        "export declare const mutableArray: string[];",
        "export declare const emptyTuple: [];",
        "export type Variadic<T extends readonly unknown[]> = [string, ...T];",
        "",
      ].join("\n"),
    );
    const mutated = await captureIndexSnapshot(
      [
        "export declare const mutableTuple: readonly [string, number];",
        "export declare const optionalTuple: [string, number | undefined];",
        "export declare const restTuple: [string, number];",
        "export declare const mutableArray: readonly string[];",
        "export declare const emptyTuple: readonly [];",
        "export type Variadic<T extends readonly unknown[]> = [string, ...T[]];",
        "",
      ].join("\n"),
    );

    const gateReport = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(baseline)),
        captureCandidate: () => Promise.resolve(ok(mutated)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(gateReport.status).toBe("failed");
    expect(gateReport.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    expect(gateReport.details.kind).toBe("public_api");
    if (gateReport.details.kind === "public_api") {
      expect(gateReport.details.changed.map((entry) => entry.name).sort()).toEqual([
        "Variadic",
        "emptyTuple",
        "mutableArray",
        "mutableTuple",
        "optionalTuple",
        "restTuple",
      ]);
    }

    // Legacy ts-identity-1.1 snapshot must be refused against ts-identity-1.2 (IDENTITY_VERSION_MISMATCH).
    const legacySnapshot: UnifiedPublicApiSnapshot = {
      ...baseline,
      identityVersion: "ts-identity-1.1",
    };
    const versionDiff = diffPublicApiSnapshots(legacySnapshot, baseline);
    expect(versionDiff.comparable).toBe(false);
    expect(versionDiff.incomparableReason).toBe("IDENTITY_VERSION_MISMATCH");

    // TS static analysis provider exposes ts-identity-1.2 as factContextFingerprint so cache keys invalidate.
    const adapter = createTypeScriptLanguageAdapter();
    expect(adapter.analysis.factContextFingerprint).toBe("ts-identity-1.2");
    const detected = await adapter.detector.detectProjects({
      workspaceRootAbs: writeIndexProject("export const x = 1;\n"),
    });
    expect(detected.ok).toBe(true);
    if (!detected.ok || detected.value[0] === undefined) return;
    const oldFp = computeProjectUnitConfigFingerprint(detected.value[0], "ts-identity-1.1");
    const newFp = computeProjectUnitConfigFingerprint(
      detected.value[0],
      adapter.analysis.factContextFingerprint,
    );
    expect(newFp).not.toBe(oldFp);
  });
});
