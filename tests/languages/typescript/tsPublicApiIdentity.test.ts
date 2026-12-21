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
    expect(snapshot.value.identityVersion).toBe("ts-identity-1.6");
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

    // Legacy ts-identity-1.1..1.5 snapshots must be refused against ts-identity-1.6 (IDENTITY_VERSION_MISMATCH).
    for (const legacyVersion of [
      "ts-identity-1.1",
      "ts-identity-1.2",
      "ts-identity-1.3",
      "ts-identity-1.4",
      "ts-identity-1.5",
    ] as const) {
      const legacySnapshot: UnifiedPublicApiSnapshot = {
        ...baseline,
        identityVersion: legacyVersion,
      };
      const versionDiff = diffPublicApiSnapshots(legacySnapshot, baseline);
      expect(versionDiff.comparable, legacyVersion).toBe(false);
      expect(versionDiff.incomparableReason, legacyVersion).toBe("IDENTITY_VERSION_MISMATCH");
    }

    // TS static analysis provider exposes ts-identity-1.6 as factContextFingerprint so cache keys invalidate.
    const adapter = createTypeScriptLanguageAdapter();
    expect(adapter.analysis.factContextFingerprint).toBe("ts-identity-1.6");
    const detected = await adapter.detector.detectProjects({
      workspaceRootAbs: writeIndexProject("export const x = 1;\n"),
    });
    expect(detected.ok).toBe(true);
    if (!detected.ok || detected.value[0] === undefined) return;
    const oldFp11 = computeProjectUnitConfigFingerprint(detected.value[0], "ts-identity-1.1");
    const oldFp12 = computeProjectUnitConfigFingerprint(detected.value[0], "ts-identity-1.2");
    const oldFp13 = computeProjectUnitConfigFingerprint(detected.value[0], "ts-identity-1.3");
    const oldFp14 = computeProjectUnitConfigFingerprint(detected.value[0], "ts-identity-1.4");
    const oldFp15 = computeProjectUnitConfigFingerprint(detected.value[0], "ts-identity-1.5");
    const newFp = computeProjectUnitConfigFingerprint(
      detected.value[0],
      adapter.analysis.factContextFingerprint,
    );
    expect(newFp).not.toBe(oldFp11);
    expect(newFp).not.toBe(oldFp12);
    expect(newFp).not.toBe(oldFp13);
    expect(newFp).not.toBe(oldFp14);
    expect(newFp).not.toBe(oldFp15);
  });

  it("structurally expands classes, generic classes, generic interfaces, and generic type aliases while guarding cycles (R2v-01)", async () => {
    const base = await captureIndexSnapshot(
      [
        "export class Box {",
        "  value = 1;",
        "  get(): number { return this.value; }",
        "}",
        'export class GenClass<T extends string = "a"> {',
        "  item!: T;",
        "  read(prefix: string): T { return this.item; }",
        "}",
        "export class GenClassMembers<T> {",
        "  item!: T;",
        "  format(): string { return String(this.item); }",
        "}",
        "export interface GenIface<T extends { id: string }, U = number> {",
        "  data: T;",
        "  extra: U;",
        "}",
        "export type GenAlias<T extends number = 1> = { value: T };",
        "export class RecursiveBox<T> {",
        "  value!: T;",
        "  next?: RecursiveBox<T>;",
        "  alt?: RecursiveBox<number>;",
        "}",
        "",
      ].join("\n"),
    );
    const mutated = await captureIndexSnapshot(
      [
        "export class Box {",
        "}",
        'export class GenClass<T extends number = 1> {',
        "  read(prefix: number): T { throw new Error(String(prefix)); }",
        "}",
        "export class GenClassMembers<T> {",
        "}",
        "export interface GenIface<T extends { id: number }, U = string> {",
        "}",
        'export type GenAlias<T extends string = "a"> = { value: T };',
        "export class RecursiveBox<T> {",
        "  value!: T;",
        "  next?: RecursiveBox<T>;",
        "  alt?: RecursiveBox<string>;",
        "}",
        "",
      ].join("\n"),
    );

    const gate = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(base)),
        captureCandidate: () => Promise.resolve(ok(mutated)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(gate.status).toBe("failed");
    expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    expect(gate.details.kind).toBe("public_api");
    if (gate.details.kind === "public_api") {
      expect(gate.details.changed.map((entry) => entry.name).sort()).toEqual([
        "Box",
        "GenAlias",
        "GenClass",
        "GenClassMembers",
        "GenIface",
        "RecursiveBox",
      ]);
    }
  });

  it("includes both value and type exports of `export * as ns` (mixed and pure-type modules) without leaking host paths (R2v-02, R2v-03)", async () => {
    const captureMultiFile = async (files: Readonly<Record<string, string>>): Promise<{
      readonly root: string;
      readonly snapshot: UnifiedPublicApiSnapshot;
    }> => {
      const root = makeTempDir("fasc-ts-ns-");
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
            strict: true,
            noEmit: true,
          },
          include: ["src/**/*.ts"],
        }),
        "utf8",
      );
      fs.writeFileSync(path.join(root, "package.json"), '{"name":"ts-ns","type":"module"}', "utf8");
      for (const [rel, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(root, rel), content, "utf8");
      }
      const adapter = createTypeScriptLanguageAdapter();
      const detected = await adapter.detector.detectProjects({ workspaceRootAbs: root });
      expect(detected.ok).toBe(true);
      if (!detected.ok || detected.value[0] === undefined) throw new Error("detect failed");
      const opened = await adapter.analysis.openSession({
        workspaceRootAbs: root,
        projectUnit: detected.value[0],
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) throw new Error("open failed");
      try {
        const snap = await opened.value.capturePublicApi();
        expect(snap.ok).toBe(true);
        if (!snap.ok) throw new Error("capture failed");
        return { root, snapshot: snap.value };
      } finally {
        await opened.value.dispose();
      }
    };

    const baseFiles = {
      "src/payment.ts": [
        "export function pay(cents: number): number { return cents; }",
        "export interface Receipt { id: string; }",
        'export type Currency = "USD" | "EUR";',
        "",
      ].join("\n"),
      "src/typesOnly.ts": [
        "export interface PureIface { token: string; }",
        'export type PureAlias = "a" | "b";',
        "",
      ].join("\n"),
      "src/index.ts": [
        'export * as paymentNs from "./payment.ts";',
        'export * as typesNs from "./typesOnly.ts";',
        "",
      ].join("\n"),
    };

    const first = await captureMultiFile(baseFiles);
    const secondSameDirElsewhere = await captureMultiFile(baseFiles);
    const firstPay = first.snapshot.exports.find((e) => e.name === "paymentNs");
    const secondPay = secondSameDirElsewhere.snapshot.exports.find((e) => e.name === "paymentNs");
    expect(firstPay?.comparisonSignature).not.toBeNull();
    // Cross-directory snapshots must be byte-identical and contain zero host absolute paths.
    expect(firstPay?.comparisonSignature).toBe(secondPay?.comparisonSignature);
    expect(firstPay?.comparisonSignature).not.toContain(first.root.replace(/\\/g, "/"));
    expect(firstPay?.comparisonSignature).not.toMatch(/[a-zA-Z]:[\\/]/);

    // Deleting type exports from mixed and pure-type namespace modules MUST fail PublicApiGate.
    const removedTypes = await captureMultiFile({
      "src/payment.ts": "export function pay(cents: number): number { return cents; }\n",
      "src/typesOnly.ts": 'export type PureAlias = "a" | "b";\n',
      "src/index.ts": baseFiles["src/index.ts"],
    });
    const gate = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(first.snapshot)),
        captureCandidate: () => Promise.resolve(ok(removedTypes.snapshot)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(gate.status).toBe("failed");
    expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    expect(gate.details.kind).toBe("public_api");
    if (gate.details.kind === "public_api") {
      expect(gate.details.changed.map((entry) => entry.name).sort()).toEqual([
        "paymentNs",
        "typesNs",
      ]);
    }
  });

  it("distinguishes Readonly<T>, mapped readonly types, -readonly, and `as const` objects semantically (R2v-04)", async () => {
    const base = await captureIndexSnapshot(
      [
        "interface Base { a: string; b: number; }",
        "interface RoBase { readonly a: string; readonly b: number; }",
        "export declare const roUtility: Readonly<{ a: string; b: number }>;",
        "export declare const mutToRo: { a: string; b: number };",
        "export declare const mappedRo: { readonly [K in keyof Base]: Base[K] };",
        "export declare const unmappedMut: { -readonly [K in keyof RoBase]: RoBase[K] };",
        'export const asConstObj = { a: 1, b: "x" } as const;',
        'export const nestedConst = { inner: { k: 1 } } as const;',
        "",
      ].join("\n"),
    );
    const mutated = await captureIndexSnapshot(
      [
        "interface Base { a: string; b: number; }",
        "interface RoBase { readonly a: string; readonly b: number; }",
        "export declare const roUtility: { a: string; b: number };",
        "export declare const mutToRo: Readonly<{ a: string; b: number }>;",
        "export declare const mappedRo: { [K in keyof Base]: Base[K] };",
        "export declare const unmappedMut: { readonly [K in keyof RoBase]: RoBase[K] };",
        'export const asConstObj: { a: 1; b: "x" } = { a: 1, b: "x" };',
        "export const nestedConst: { readonly inner: { k: 1 } } = { inner: { k: 1 } };",
        "",
      ].join("\n"),
    );

    const gate = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(base)),
        captureCandidate: () => Promise.resolve(ok(mutated)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(gate.status).toBe("failed");
    expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    expect(gate.details.kind).toBe("public_api");
    if (gate.details.kind === "public_api") {
      expect(gate.details.changed.map((entry) => entry.name).sort()).toEqual([
        "asConstObj",
        "mappedRo",
        "mutToRo",
        "nestedConst",
        "roUtility",
        "unmappedMut",
      ]);
    }
  });

  it("encodes class member visibility and abstract modifiers while keeping explicit public equivalent to implicit (R2v2-01)", async () => {
    const implicitPublic = await captureIndexExports(
      [
        "export class Svc {",
        '  token = "a";',
        "  run(): number { return 1; }",
        "}",
        "",
      ].join("\n"),
    );
    const explicitPublic = await captureIndexExports(
      [
        "export class Svc {",
        '  public token = "a";',
        "  public run(): number { return 1; }",
        "}",
        "",
      ].join("\n"),
    );
    expect(comparisonOf(explicitPublic, "Svc")).not.toBeNull();
    expect(comparisonOf(explicitPublic, "Svc")).toBe(comparisonOf(implicitPublic, "Svc"));

    const toPrivate = await captureIndexExports(
      [
        "export class Svc {",
        '  private token = "a";',
        "  public run(): number { return 1; }",
        "}",
        "",
      ].join("\n"),
    );
    const toProtected = await captureIndexExports(
      [
        "export class Svc {",
        '  protected token = "a";',
        "  public run(): number { return 1; }",
        "}",
        "",
      ].join("\n"),
    );
    const toAbstractClass = await captureIndexExports(
      [
        "export abstract class Svc {",
        '  public token = "a";',
        "  public run(): number { return 1; }",
        "}",
        "",
      ].join("\n"),
    );
    const toAbstractMethod = await captureIndexExports(
      [
        "export abstract class Svc {",
        '  public token = "a";',
        "  public abstract run(): number;",
        "}",
        "",
      ].join("\n"),
    );
    const concreteCtor = await captureIndexExports(
      "export type Ctor = new (x: number) => { ok: boolean };\n",
    );
    const abstractCtor = await captureIndexExports(
      "export type Ctor = abstract new (x: number) => { ok: boolean };\n",
    );

    expect(comparisonOf(toPrivate, "Svc")).not.toBe(comparisonOf(explicitPublic, "Svc"));
    expect(comparisonOf(toProtected, "Svc")).not.toBe(comparisonOf(explicitPublic, "Svc"));
    expect(comparisonOf(toPrivate, "Svc")).not.toBe(comparisonOf(toProtected, "Svc"));
    expect(comparisonOf(toAbstractClass, "Svc")).not.toBe(comparisonOf(explicitPublic, "Svc"));
    expect(comparisonOf(toAbstractMethod, "Svc")).not.toBe(comparisonOf(toAbstractClass, "Svc"));
    expect(comparisonOf(abstractCtor, "Ctor")).not.toBe(comparisonOf(concreteCtor, "Ctor"));
  });

  it("distinguishes `export type * as mod` and type-only namespace member aliases from runtime value exports (R2v2-02)", async () => {
    const captureMultiFile = async (files: Readonly<Record<string, string>>): Promise<UnifiedPublicApiSnapshot> => {
      const root = makeTempDir("fasc-ts-r2v2-ns-");
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
            strict: true,
            noEmit: true,
          },
          include: ["src/**/*.ts"],
        }),
        "utf8",
      );
      fs.writeFileSync(path.join(root, "package.json"), '{"name":"ts-r2v2-ns","type":"module"}', "utf8");
      for (const [rel, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(root, rel), content, "utf8");
      }
      const adapter = createTypeScriptLanguageAdapter();
      const detected = await adapter.detector.detectProjects({ workspaceRootAbs: root });
      expect(detected.ok).toBe(true);
      if (!detected.ok || detected.value[0] === undefined) throw new Error("detect failed");
      const opened = await adapter.analysis.openSession({
        workspaceRootAbs: root,
        projectUnit: detected.value[0],
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) throw new Error("open failed");
      try {
        const snap = await opened.value.capturePublicApi();
        expect(snap.ok).toBe(true);
        if (!snap.ok) throw new Error("capture failed");
        return snap.value;
      } finally {
        await opened.value.dispose();
      }
    };

    const clsSource = [
      "export class MyClass {",
      "  value = 1;",
      "}",
      "export interface Receipt {",
      "  id: string;",
      "}",
      "export function pay(cents: number): number { return cents; }",
      "",
    ].join("\n");

    const baseSnap = await captureMultiFile({
      "src/cls.ts": clsSource,
      "src/mod.ts": [
        'export { MyClass as MyClassAlias } from "./cls.ts";',
        'export { MyClass } from "./cls.ts";',
        'export { Receipt, pay } from "./cls.ts";',
        "",
      ].join("\n"),
      "src/typesOnly.ts": "export interface PureIface { token: string; }\n",
      "src/index.ts": [
        'export * as modNs from "./mod.ts";',
        'export * as pureNs from "./typesOnly.ts";',
        "",
      ].join("\n"),
    });

    // (1) Changing `export * as modNs` / `export * as pureNs` to `export type * as ...` MUST change category & signature.
    const typeOnlyNsSnap = await captureMultiFile({
      "src/cls.ts": clsSource,
      "src/mod.ts": [
        'export { MyClass as MyClassAlias } from "./cls.ts";',
        'export { MyClass } from "./cls.ts";',
        'export { Receipt, pay } from "./cls.ts";',
        "",
      ].join("\n"),
      "src/typesOnly.ts": "export interface PureIface { token: string; }\n",
      "src/index.ts": [
        'export type * as modNs from "./mod.ts";',
        'export type * as pureNs from "./typesOnly.ts";',
        "",
      ].join("\n"),
    });

    const typeModEntry = typeOnlyNsSnap.exports.find((e) => e.name === "modNs");
    const typePureEntry = typeOnlyNsSnap.exports.find((e) => e.name === "pureNs");
    expect(typeModEntry?.category).toBe("type");
    expect(typeModEntry?.comparisonSignature).toMatch(/^type-namespace /);
    expect(typePureEntry?.category).toBe("type");
    expect(typePureEntry?.comparisonSignature).toMatch(/^type-namespace /);

    const nsGate = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(baseSnap)),
        captureCandidate: () => Promise.resolve(ok(typeOnlyNsSnap)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(nsGate.status).toBe("failed");
    expect(nsGate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    if (nsGate.details.kind === "public_api") {
      expect(nsGate.details.changed.map((e) => e.name).sort()).toEqual(["modNs", "pureNs"]);
    }

    // (2) Stripping value space via `export { type MyClass as MyClassAlias }` or `export type { MyClass }` inside a namespace MUST fail PublicApiGate.
    const inlineTypeAliasSnap = await captureMultiFile({
      "src/cls.ts": clsSource,
      "src/mod.ts": [
        'export { type MyClass as MyClassAlias } from "./cls.ts";',
        'export { MyClass } from "./cls.ts";',
        'export { Receipt, pay } from "./cls.ts";',
        "",
      ].join("\n"),
      "src/typesOnly.ts": "export interface PureIface { token: string; }\n",
      "src/index.ts": [
        'export * as modNs from "./mod.ts";',
        'export * as pureNs from "./typesOnly.ts";',
        "",
      ].join("\n"),
    });
    const declTypeAliasSnap = await captureMultiFile({
      "src/cls.ts": clsSource,
      "src/mod.ts": [
        'export { MyClass as MyClassAlias } from "./cls.ts";',
        'export type { MyClass } from "./cls.ts";',
        'export { Receipt, pay } from "./cls.ts";',
        "",
      ].join("\n"),
      "src/typesOnly.ts": "export interface PureIface { token: string; }\n",
      "src/index.ts": [
        'export * as modNs from "./mod.ts";',
        'export * as pureNs from "./typesOnly.ts";',
        "",
      ].join("\n"),
    });

    for (const mutatedSnap of [inlineTypeAliasSnap, declTypeAliasSnap]) {
      const aliasGate = await runPublicApiGate({
        provider: {
          captureBaseline: () => Promise.resolve(ok(baseSnap)),
          captureCandidate: () => Promise.resolve(ok(mutatedSnap)),
        },
        policy: { failOnAddedExports: false },
      });
      expect(aliasGate.status).toBe("failed");
      expect(aliasGate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
      if (aliasGate.details.kind === "public_api") {
        expect(aliasGate.details.changed.map((e) => e.name)).toEqual(["modNs"]);
      }
    }
  });

  it("encodes constructor visibility (public/protected/private) including inheritance and subclass overrides (R2v3-01)", async () => {
    const implicitCtor = await captureIndexExports(
      "export class Box { value = 1; constructor(v: number) { this.value = v; } }\n",
    );
    const explicitPublicCtor = await captureIndexExports(
      "export class Box { value = 1; public constructor(v: number) { this.value = v; } }\n",
    );
    expect(comparisonOf(explicitPublicCtor, "Box")).not.toBeNull();
    expect(comparisonOf(explicitPublicCtor, "Box")).toBe(comparisonOf(implicitCtor, "Box"));

    const protectedCtor = await captureIndexExports(
      "export class Box { value = 1; protected constructor(v: number) { this.value = v; } }\n",
    );
    const privateCtor = await captureIndexExports(
      "export class Box { value = 1; private constructor(v: number) { this.value = v; } }\n",
    );
    expect(comparisonOf(protectedCtor, "Box")).not.toBe(comparisonOf(explicitPublicCtor, "Box"));
    expect(comparisonOf(privateCtor, "Box")).not.toBe(comparisonOf(explicitPublicCtor, "Box"));
    expect(comparisonOf(privateCtor, "Box")).not.toBe(comparisonOf(protectedCtor, "Box"));

    // Subclass inheriting a protected constructor vs overriding with a public constructor.
    const inheritedProtected = await captureIndexExports(
      [
        "export class Base { protected constructor(public readonly v: number) {} }",
        "export class Sub extends Base {}",
        "",
      ].join("\n"),
    );
    const overriddenPublic = await captureIndexExports(
      [
        "export class Base { protected constructor(public readonly v: number) {} }",
        "export class Sub extends Base { public constructor(v: number) { super(v); } }",
        "",
      ].join("\n"),
    );
    const inheritedPublic = await captureIndexExports(
      [
        "export class Base { public constructor(public readonly v: number) {} }",
        "export class Sub extends Base {}",
        "",
      ].join("\n"),
    );
    expect(comparisonOf(inheritedProtected, "Sub")).not.toBe(comparisonOf(overriddenPublic, "Sub"));
    expect(comparisonOf(inheritedProtected, "Sub")).not.toBe(comparisonOf(inheritedPublic, "Sub"));
  });

  it("detects type-only alias chains across `export *` barrels and `import type; export` at top-level entries (R2v3-02)", async () => {
    const captureMultiFile = async (files: Readonly<Record<string, string>>): Promise<UnifiedPublicApiSnapshot> => {
      const root = makeTempDir("fasc-ts-r2v3-alias-");
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
            strict: true,
            noEmit: true,
          },
          include: ["src/**/*.ts"],
        }),
        "utf8",
      );
      fs.writeFileSync(path.join(root, "package.json"), '{"name":"ts-r2v3-alias","type":"module"}', "utf8");
      for (const [rel, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(root, rel), content, "utf8");
      }
      const adapter = createTypeScriptLanguageAdapter();
      const detected = await adapter.detector.detectProjects({ workspaceRootAbs: root });
      expect(detected.ok).toBe(true);
      if (!detected.ok || detected.value[0] === undefined) throw new Error("detect failed");
      const opened = await adapter.analysis.openSession({
        workspaceRootAbs: root,
        projectUnit: detected.value[0],
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) throw new Error("open failed");
      try {
        const snap = await opened.value.capturePublicApi();
        expect(snap.ok).toBe(true);
        if (!snap.ok) throw new Error("capture failed");
        return snap.value;
      } finally {
        await opened.value.dispose();
      }
    };

    const commonFiles = {
      "src/mod.ts": "export class Widget { id = 1; }\nexport function compute(x: number): number { return x * 2; }\n",
      "src/cls.ts": "export class MyClass { value = 1; }\nexport class DirectClass { flag = true; }\n",
    };

    const baseSnap = await captureMultiFile({
      ...commonFiles,
      "src/barrel.ts": [
        'export * as mod from "./mod.ts";',
        'export { MyClass } from "./cls.ts";',
        "",
      ].join("\n"),
      "src/index.ts": [
        'export * from "./barrel.ts";',
        'import { DirectClass, MyClass as LocalClass } from "./cls.ts";',
        "export { DirectClass, LocalClass };",
        "",
      ].join("\n"),
    });

    const mutatedSnap = await captureMultiFile({
      ...commonFiles,
      "src/barrel.ts": [
        'export type * as mod from "./mod.ts";',
        'export type { MyClass } from "./cls.ts";',
        "",
      ].join("\n"),
      "src/index.ts": [
        'export * from "./barrel.ts";',
        'import type { DirectClass, MyClass as LocalClass } from "./cls.ts";',
        "export { DirectClass, LocalClass };",
        "",
      ].join("\n"),
    });

    expect(mutatedSnap.exports.find((e) => e.name === "mod")?.category).toBe("type");
    expect(mutatedSnap.exports.find((e) => e.name === "MyClass")?.category).toBe("type");
    expect(mutatedSnap.exports.find((e) => e.name === "DirectClass")?.category).toBe("type");
    expect(mutatedSnap.exports.find((e) => e.name === "LocalClass")?.category).toBe("type");

    const gate = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(baseSnap)),
        captureCandidate: () => Promise.resolve(ok(mutatedSnap)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(gate.status).toBe("failed");
    expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    if (gate.details.kind === "public_api") {
      expect(gate.details.changed.map((e) => e.name).sort()).toEqual([
        "DirectClass",
        "LocalClass",
        "MyClass",
        "mod",
      ]);
    }
  });

  it("preserves value-member type contracts inside `export type * as mod` so deleting value exports is detected (R2v3-03)", async () => {
    const captureMultiFile = async (files: Readonly<Record<string, string>>): Promise<UnifiedPublicApiSnapshot> => {
      const root = makeTempDir("fasc-ts-r2v3-typens-");
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            allowImportingTsExtensions: true,
            strict: true,
            noEmit: true,
          },
          include: ["src/**/*.ts"],
        }),
        "utf8",
      );
      fs.writeFileSync(path.join(root, "package.json"), '{"name":"ts-r2v3-typens","type":"module"}', "utf8");
      for (const [rel, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(root, rel), content, "utf8");
      }
      const adapter = createTypeScriptLanguageAdapter();
      const detected = await adapter.detector.detectProjects({ workspaceRootAbs: root });
      expect(detected.ok).toBe(true);
      if (!detected.ok || detected.value[0] === undefined) throw new Error("detect failed");
      const opened = await adapter.analysis.openSession({
        workspaceRootAbs: root,
        projectUnit: detected.value[0],
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) throw new Error("open failed");
      try {
        const snap = await opened.value.capturePublicApi();
        expect(snap.ok).toBe(true);
        if (!snap.ok) throw new Error("capture failed");
        return snap.value;
      } finally {
        await opened.value.dispose();
      }
    };

    const baseSnap = await captureMultiFile({
      "src/mod.ts": [
        "export interface Config { timeout: number; }",
        "export function compute(x: number): number { return x * 2; }",
        "",
      ].join("\n"),
      "src/index.ts": 'export type * as mod from "./mod.ts";\n',
    });

    const removedComputeSnap = await captureMultiFile({
      "src/mod.ts": "export interface Config { timeout: number; }\n",
      "src/index.ts": 'export type * as mod from "./mod.ts";\n',
    });

    const baseMod = baseSnap.exports.find((e) => e.name === "mod");
    expect(baseMod?.category).toBe("type");
    expect(baseMod?.comparisonSignature).toContain("type-only-value compute:");

    const gate = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(baseSnap)),
        captureCandidate: () => Promise.resolve(ok(removedComputeSnap)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(gate.status).toBe("failed");
    expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    if (gate.details.kind === "public_api") {
      expect(gate.details.changed.map((e) => e.name)).toEqual(["mod"]);
    }
  });

  async function captureMultiFileProject(
    prefix: string,
    files: Readonly<Record<string, string>>,
  ): Promise<UnifiedPublicApiSnapshot> {
    const root = makeTempDir(prefix);
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowImportingTsExtensions: true,
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "utf8",
    );
    fs.writeFileSync(path.join(root, "package.json"), `{"name":"${prefix}","type":"module"}`, "utf8");
    for (const [rel, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(root, rel), content, "utf8");
    }
    const adapter = createTypeScriptLanguageAdapter();
    const detected = await adapter.detector.detectProjects({ workspaceRootAbs: root });
    expect(detected.ok).toBe(true);
    if (!detected.ok || detected.value[0] === undefined) throw new Error("detect failed");
    const opened = await adapter.analysis.openSession({
      workspaceRootAbs: root,
      projectUnit: detected.value[0],
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("open failed");
    try {
      const snap = await opened.value.capturePublicApi();
      expect(snap.ok).toBe(true);
      if (!snap.ok) throw new Error("capture failed");
      return snap.value;
    } finally {
      await opened.value.dispose();
    }
  }

  async function expectBreakingChanges(
    baseline: UnifiedPublicApiSnapshot,
    candidate: UnifiedPublicApiSnapshot,
    expectedChangedNames: readonly string[],
  ): Promise<void> {
    const gate = await runPublicApiGate({
      provider: {
        captureBaseline: () => Promise.resolve(ok(baseline)),
        captureCandidate: () => Promise.resolve(ok(candidate)),
      },
      policy: { failOnAddedExports: false },
    });
    expect(gate.status).toBe("failed");
    expect(gate.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    if (gate.details.kind === "public_api") {
      expect(gate.details.changed.map((e) => e.name).sort()).toEqual([...expectedChangedNames].sort());
    }
  }

  function requireExport(
    snapshot: UnifiedPublicApiSnapshot,
    name: string,
  ): UnifiedPublicApiSnapshot["exports"][number] {
    const found = snapshot.exports.find((e) => e.name === name);
    expect(found, name).toBeDefined();
    if (found === undefined) throw new Error(`Missing export ${name}`);
    return found;
  }

  it("detects `export type *` star re-exports across top-level, multi-hop barrels, namespaces, cycles, and mixed explicit exports (R2v4-01)", async () => {
    const captureStar = (files: Readonly<Record<string, string>>): Promise<UnifiedPublicApiSnapshot> =>
      captureMultiFileProject("fasc-ts-r2v4-star-", files);

    const modSource = [
      "export class MyClass { value = 1; }",
      "export function compute(x: number): number { return x * 2; }",
      "export interface Spec { id: string; }",
      "",
    ].join("\n");

    // (1) Top-level `export *` -> `export type *`
    const topBase = await captureStar({
      "src/mod.ts": modSource,
      "src/index.ts": 'export * from "./mod.ts";\n',
    });
    const topTypeStar = await captureStar({
      "src/mod.ts": modSource,
      "src/index.ts": 'export type * from "./mod.ts";\n',
    });
    expect(requireExport(topBase, "MyClass").category).toBe("value-and-type");
    expect(requireExport(topBase, "compute").category).toBe("value");
    expect(requireExport(topTypeStar, "MyClass").category).toBe("type");
    expect(requireExport(topTypeStar, "compute").category).toBe("type");
    expect(requireExport(topTypeStar, "compute").comparisonSignature).toMatch(/^type-only-value /);
    await expectBreakingChanges(topBase, topTypeStar, ["MyClass", "compute"]);

    // (2) Multi-hop barrel `export *` -> `export type *`
    const hopBase = await captureStar({
      "src/mod.ts": modSource,
      "src/barrel.ts": 'export * from "./mod.ts";\n',
      "src/index.ts": 'export * from "./barrel.ts";\n',
    });
    const hopTypeStar = await captureStar({
      "src/mod.ts": modSource,
      "src/barrel.ts": 'export type * from "./mod.ts";\n',
      "src/index.ts": 'export * from "./barrel.ts";\n',
    });
    expect(requireExport(hopTypeStar, "MyClass").category).toBe("type");
    expect(requireExport(hopTypeStar, "compute").category).toBe("type");
    await expectBreakingChanges(hopBase, hopTypeStar, ["MyClass", "compute"]);

    // (3) Namespace `export * as barrel` where `barrel.ts` changes `export *` -> `export type *`
    const nsBase = await captureStar({
      "src/mod.ts": modSource,
      "src/barrel.ts": 'export * from "./mod.ts";\n',
      "src/index.ts": 'export * as barrel from "./barrel.ts";\n',
    });
    const nsTypeStar = await captureStar({
      "src/mod.ts": modSource,
      "src/barrel.ts": 'export type * from "./mod.ts";\n',
      "src/index.ts": 'export * as barrel from "./barrel.ts";\n',
    });
    const nsSig = requireExport(nsTypeStar, "barrel").comparisonSignature ?? "";
    expect(nsSig).toContain("type MyClass:");
    expect(nsSig).not.toContain("value-and-type MyClass:");
    expect(nsSig).toContain("type-only-value compute:");
    await expectBreakingChanges(nsBase, nsTypeStar, ["barrel"]);

    // (4) Mixed `export type *` + explicit `export { MyClass }`: MyClass stays value-and-type, compute becomes type
    const mixedSnap = await captureStar({
      "src/mod.ts": modSource,
      "src/index.ts": [
        'export type * from "./mod.ts";',
        'export { MyClass } from "./mod.ts";',
        "",
      ].join("\n"),
    });
    expect(requireExport(mixedSnap, "MyClass").category).toBe("value-and-type");
    expect(requireExport(mixedSnap, "compute").category).toBe("type");
    expect(requireExport(mixedSnap, "Spec").category).toBe("type");
    await expectBreakingChanges(topBase, mixedSnap, ["compute"]);

    // (5) Circular `export *` graph terminates cleanly without infinite recursion
    const cyclicSnap = await captureStar({
      "src/mod.ts": modSource,
      "src/a.ts": 'export * from "./b.ts";\nexport type * from "./mod.ts";\n',
      "src/b.ts": 'export * from "./a.ts";\nexport class LocalInB { ok = true; }\n',
      "src/index.ts": 'export * from "./a.ts";\n',
    });
    expect(requireExport(cyclicSnap, "LocalInB").category).toBe("value-and-type");
    expect(requireExport(cyclicSnap, "MyClass").category).toBe("type");
    expect(requireExport(cyclicSnap, "compute").category).toBe("type");
  });

  it("preserves canonical value signatures for top-level type-only pure-value exports instead of collapsing to any (R2v4-02)", async () => {
    const captureValType = (files: Readonly<Record<string, string>>): Promise<UnifiedPublicApiSnapshot> =>
      captureMultiFileProject("fasc-ts-r2v4-valtype-", files);

    const indexSource = [
      'export type { compute, VERSION } from "./mod.ts";',
      'import type { compute as importedCompute, VERSION as importedVersion } from "./mod.ts";',
      "export { importedCompute, importedVersion };",
      "",
    ].join("\n");

    const baseMod = [
      "export function compute(x: number): number { return x * 2; }",
      "export const VERSION = 1 as const;",
      "",
    ].join("\n");

    const baseSnap = await captureValType({ "src/mod.ts": baseMod, "src/index.ts": indexSource });
    for (const name of ["compute", "VERSION", "importedCompute", "importedVersion"]) {
      const entry = baseSnap.exports.find((e) => e.name === name);
      expect(entry?.category, name).toBe("type");
      expect(entry?.comparisonIndeterminateReason, name).toBeNull();
      expect(entry?.comparisonSignature, name).not.toBe("any");
      expect(entry?.comparisonSignature, name).toMatch(/^type-only-value /);
      expect(entry?.signature, name).not.toBe("any");
    }

    // Mutating pure-value signatures behind type-only exports MUST fail PublicApiGate.
    const mutatedSnap = await captureValType({
      "src/mod.ts": [
        "export function compute(x: string): boolean { return x.length > 0; }",
        'export const VERSION = "two" as const;',
        "",
      ].join("\n"),
      "src/index.ts": indexSource,
    });
    await expectBreakingChanges(baseSnap, mutatedSnap, [
      "VERSION",
      "compute",
      "importedCompute",
      "importedVersion",
    ]);

    // Contrast runtime `export { compute, VERSION }` vs `export type { compute, VERSION }`.
    const runtimeSnap = await captureValType({
      "src/mod.ts": baseMod,
      "src/index.ts": 'export { compute, VERSION } from "./mod.ts";\n',
    });
    const typeOnlySnap = await captureValType({
      "src/mod.ts": baseMod,
      "src/index.ts": 'export type { compute, VERSION } from "./mod.ts";\n',
    });
    expect(runtimeSnap.exports.find((e) => e.name === "compute")?.category).toBe("value");
    expect(typeOnlySnap.exports.find((e) => e.name === "compute")?.category).toBe("type");
    expect(runtimeSnap.exports.find((e) => e.name === "compute")?.comparisonSignature).not.toBe(
      typeOnlySnap.exports.find((e) => e.name === "compute")?.comparisonSignature,
    );
    await expectBreakingChanges(runtimeSnap, typeOnlySnap, ["VERSION", "compute"]);

    // Unresolved type-only export (neither Value nor Type) must fail closed, never collapse to "any".
    const unresolvedSnap = await captureValType({
      "src/index.ts": 'export type { Missing } from "./does-not-exist.ts";\n',
    });
    const missingEntry = unresolvedSnap.exports.find((e) => e.name === "Missing");
    expect(missingEntry?.category).toBe("type");
    expect(missingEntry?.comparisonSignature).toBeNull();
    expect(missingEntry?.comparisonIndeterminateReason).not.toBeNull();
  });
});
