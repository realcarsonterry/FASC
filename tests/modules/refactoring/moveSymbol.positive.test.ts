import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyTransformPlan, planMoveSymbol } from "../../../src/languages/typescript/transforms/planApplier.js";
import { openTsAnalysisSession as openAnalysisSession } from "../../helpers/openTsAnalysis.js";

const FIXTURE_ROOT = path.resolve("fixtures/messy-monolith");
const TSC_CLI = path.resolve("node_modules/typescript/bin/tsc");

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeProjectFiles(root: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(root, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
}

function sha256File(absPath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

function runTscNoEmit(projectRoot: string): void {
  try {
    execFileSync(process.execPath, [TSC_CLI, "--noEmit", "-p", path.join(projectRoot, "tsconfig.json")], {
      stdio: "pipe",
      encoding: "utf8",
    });
  } catch (error: unknown) {
    const execErr = error as { stdout?: string; stderr?: string; message?: string };
    throw new Error(
      `tsc --noEmit failed:\n${execErr.stdout ?? ""}\n${execErr.stderr ?? ""}\n${execErr.message ?? ""}`,
    );
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("moveSymbol positive transformations", () => {
  it("moves buildCustomerNotice from messy-monolith with preserveReExport: true, keeps public API, passes tsc & fixture tests, and leaves untouched files byte-identical", async () => {
    const workDir = createTempDir("refact-m5-fixture-");
    fs.cpSync(FIXTURE_ROOT, workDir, { recursive: true });

    const untouchedRelativeFiles = [
      "src/index.ts",
      "src/orderFlow.ts",
      "src/billingFlow.ts",
      "src/dynamicLoader.ts",
      "src/legacyTypes.ts",
      "tests/godService.test.ts",
    ];
    const untouchedBefore = new Map(
      untouchedRelativeFiles.map((rel) => [rel, sha256File(path.join(workDir, rel))]),
    );

    const beforeSession = await openAnalysisSession({ targetPath: workDir });
    expect(beforeSession.ok).toBe(true);
    if (!beforeSession.ok) {
      return;
    }
    const beforeApi = await beforeSession.value.capturePublicApi();
    await beforeSession.value.dispose();
    expect(beforeApi.ok).toBe(true);
    if (!beforeApi.ok) {
      return;
    }

    const planResult = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/godService.ts|function|buildCustomerNotice",
      targetPath: "src/notices/customerNotice.ts",
    });
    expect(planResult.ok).toBe(true);
    if (!planResult.ok) {
      return;
    }
    const plan = planResult.value;
    expect(plan.preserveReExport).toBe(true);
    expect(plan.importExtensionStyle).toBe("ts-extension");
    expect(plan.reExport?.targetSpecifier).toBe("./notices/customerNotice.ts");
    // Pure planning must not touch disk.
    expect(fs.existsSync(path.join(workDir, "src/notices/customerNotice.ts"))).toBe(false);

    const applyResult = applyTransformPlan({ workspaceRoot: workDir, plan });
    expect(applyResult.ok).toBe(true);
    if (!applyResult.ok) {
      return;
    }
    const receipt = applyResult.value;
    expect(receipt.syntaxVerified).toBe(true);
    expect(receipt.appliedFiles).toHaveLength(2);
    expect(JSON.stringify(receipt)).not.toContain("Notice for");

    const movedContent = fs.readFileSync(path.join(workDir, "src/notices/customerNotice.ts"), "utf8");
    expect(movedContent).toContain('import { normalizeLegacyMetadata } from "../legacyTypes.ts"');
    expect(movedContent).toContain('import type { LegacyPayload } from "../legacyTypes.ts"');
    expect(movedContent).toContain("export function buildCustomerNotice");

    const sourceContent = fs.readFileSync(path.join(workDir, "src/godService.ts"), "utf8");
    expect(sourceContent).toContain('export { buildCustomerNotice } from "./notices/customerNotice.ts"');
    expect(sourceContent).not.toContain("normalizeLegacyMetadata");
    expect(sourceContent).not.toContain("LegacyPayload");

    for (const rel of untouchedRelativeFiles) {
      expect(sha256File(path.join(workDir, rel))).toBe(untouchedBefore.get(rel));
    }

    const afterSession = await openAnalysisSession({ targetPath: workDir });
    expect(afterSession.ok).toBe(true);
    if (!afterSession.ok) {
      return;
    }
    const afterApi = await afterSession.value.capturePublicApi();
    await afterSession.value.dispose();
    expect(afterApi.ok).toBe(true);
    if (!afterApi.ok) {
      return;
    }
    expect(afterApi.value.exports).toEqual(beforeApi.value.exports);

    runTscNoEmit(workDir);
    execFileSync(process.execPath, ["--test", "tests/godService.test.ts"], {
      cwd: workDir,
      stdio: "pipe",
    });
  });

  it("updates value, aliased, namespace, and re-export consumers under preserveReExport: false with NodeNext .js extensions", () => {
    const workDir = createTempDir("refact-m5-nodenext-");
    writeProjectFiles(workDir, {
      "package.json": JSON.stringify({ type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/pricing.ts": [
        "/** Formats an amount in USD. */",
        "export function formatPrice(amount: number): string {",
        "  return `$${amount.toFixed(2)}`;",
        "}",
        "",
        "export function otherHelper(): number {",
        "  return 42;",
        "}",
        "",
      ].join("\n"),
      "src/consumerDirect.ts": [
        'import { formatPrice, otherHelper } from "./pricing.js";',
        "export const label = () => `${formatPrice(10)}-${otherHelper()}`;",
        "",
      ].join("\n"),
      "src/consumerAliased.ts": [
        'import { formatPrice as fmt } from "./pricing.js";',
        "export const receipt = () => fmt(25);",
        "",
      ].join("\n"),
      "src/consumerNamespace.ts": [
        'import * as pricing from "./pricing.js";',
        "export const line = () => `${pricing.formatPrice(5)}:${pricing.otherHelper()}`;",
        "",
      ].join("\n"),
      "src/consumerNamespaceOnly.ts": [
        'import * as onlyPricing from "./pricing.js";',
        "export const solo = () => onlyPricing.formatPrice(9);",
        "",
      ].join("\n"),
      "src/barrel.ts": [
        'export { formatPrice, otherHelper } from "./pricing.js";',
        "",
      ].join("\n"),
      "src/unrelated.ts": "export const UNTOUCHED = 123;\n",
    });

    const unrelatedBefore = sha256File(path.join(workDir, "src/unrelated.ts"));

    const planResult = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/pricing.ts|function|formatPrice",
      targetPath: "src/utils/formatPrice.ts",
      preserveReExport: false,
    });
    expect(planResult.ok).toBe(true);
    if (!planResult.ok) {
      return;
    }
    expect(planResult.value.importExtensionStyle).toBe("js-extension");
    expect(planResult.value.reExport).toBeNull();
    expect(planResult.value.importUpdates.length).toBe(5);

    const applyResult = applyTransformPlan({ workspaceRoot: workDir, plan: planResult.value });
    expect(applyResult.ok).toBe(true);
    if (!applyResult.ok) {
      return;
    }
    expect(applyResult.value.untouchedFilesCount).toBe(1);
    expect(sha256File(path.join(workDir, "src/unrelated.ts"))).toBe(unrelatedBefore);

    const moved = fs.readFileSync(path.join(workDir, "src/utils/formatPrice.ts"), "utf8");
    expect(moved).toContain("/** Formats an amount in USD. */");
    expect(moved).toContain("export function formatPrice");

    expect(fs.readFileSync(path.join(workDir, "src/consumerDirect.ts"), "utf8")).toContain(
      'from "./utils/formatPrice.js"',
    );
    expect(fs.readFileSync(path.join(workDir, "src/consumerAliased.ts"), "utf8")).toContain(
      'import { formatPrice as fmt } from "./utils/formatPrice.js"',
    );
    expect(fs.readFileSync(path.join(workDir, "src/consumerNamespaceOnly.ts"), "utf8")).not.toContain(
      "./pricing.js",
    );
    expect(fs.readFileSync(path.join(workDir, "src/barrel.ts"), "utf8")).toContain(
      'export { formatPrice } from "./utils/formatPrice.js"',
    );

    runTscNoEmit(workDir);
  });

  it("preserves import type / export type semantics under verbatimModuleSyntax for interface & type alias moved into an existing target file", () => {
    const workDir = createTempDir("refact-m5-types-");
    writeProjectFiles(workDir, {
      "package.json": JSON.stringify({ type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          verbatimModuleSyntax: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/models.ts": [
        "/** Invoice DTO */",
        "export interface Invoice {",
        "  readonly id: string;",
        "}",
        "",
        "export type CurrencyCode = \"USD\" | \"EUR\";",
        "",
      ].join("\n"),
      "src/sharedTypes.ts": [
        "// Existing shared types file",
        "export type ExistingId = string;",
        "",
      ].join("\n"),
      "src/useTypes.ts": [
        'import type { CurrencyCode as Curr, Invoice } from "./models.js";',
        "export function describe(inv: Invoice, c: Curr): string {",
        "  return `${inv.id}:${c}`;",
        "}",
        "",
      ].join("\n"),
    });

    const planInterface = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/models.ts|interface|Invoice",
      targetPath: "src/sharedTypes.ts",
      preserveReExport: true,
    });
    expect(planInterface.ok).toBe(true);
    if (!planInterface.ok) {
      return;
    }
    expect(planInterface.value.targetExisted).toBe(true);
    expect(planInterface.value.reExport?.isTypeOnly).toBe(true);
    const applyInterface = applyTransformPlan({ workspaceRoot: workDir, plan: planInterface.value });
    expect(applyInterface.ok).toBe(true);

    const planType = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/models.ts|type|CurrencyCode",
      targetPath: "src/sharedTypes.ts",
      preserveReExport: false,
    });
    expect(planType.ok).toBe(true);
    if (!planType.ok) {
      return;
    }
    const applyType = applyTransformPlan({ workspaceRoot: workDir, plan: planType.value });
    expect(applyType.ok).toBe(true);

    const sharedTypes = fs.readFileSync(path.join(workDir, "src/sharedTypes.ts"), "utf8");
    expect(sharedTypes).toContain("// Existing shared types file");
    expect(sharedTypes).toContain("/** Invoice DTO */");
    expect(sharedTypes).toContain("export interface Invoice");
    expect(sharedTypes).toContain("export type CurrencyCode");

    const models = fs.readFileSync(path.join(workDir, "src/models.ts"), "utf8");
    expect(models).toContain('export type { Invoice } from "./sharedTypes.js"');

    const consumer = fs.readFileSync(path.join(workDir, "src/useTypes.ts"), "utf8");
    expect(consumer).toContain('import type { CurrencyCode as Curr } from "./sharedTypes.js"');

    runTscNoEmit(workDir);
  });

  it("supports extensionless Bundler tsconfig for single exported const and preserves source self-references without exporting unexported helpers", () => {
    const workDir = createTempDir("refact-m5-bundler-");
    writeProjectFiles(workDir, {
      "package.json": JSON.stringify({ type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/math.ts": [
        "function clampZero(n: number): number {",
        "  return n < 0 ? 0 : n;",
        "}",
        "",
        "export const doubleValue = (n: number): number => n * 2;",
        "",
        "export function normalize(n: number): number {",
        "  return clampZero(doubleValue(n));",
        "}",
        "",
      ].join("\n"),
      "src/app.ts": [
        'import { doubleValue } from "./math";',
        "export const out = doubleValue(4);",
        "",
      ].join("\n"),
    });

    // 1. Move unexported pure helper clampZero with preserveReExport: true (default).
    // Must add local import in math.ts and MUST NOT synthesize an export of clampZero!
    const clampPlan = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/math.ts|function|clampZero",
      targetPath: "src/ops/clampZero.ts",
      preserveReExport: true,
    });
    expect(clampPlan.ok).toBe(true);
    if (!clampPlan.ok) {
      return;
    }
    expect(clampPlan.value.wasExported).toBe(false);
    expect(clampPlan.value.reExport).toBeNull();
    expect(clampPlan.value.sourceStillReferencesSymbol).toBe(true);
    expect(clampPlan.value.importExtensionStyle).toBe("extensionless");

    const clampApply = applyTransformPlan({ workspaceRoot: workDir, plan: clampPlan.value });
    expect(clampApply.ok).toBe(true);

    const mathAfterClamp = fs.readFileSync(path.join(workDir, "src/math.ts"), "utf8");
    expect(mathAfterClamp).toContain('import { clampZero } from "./ops/clampZero"');
    expect(mathAfterClamp).not.toContain("export { clampZero }");

    // 2. Move exported single const doubleValue (still referenced inside math.ts!) with preserveReExport: false.
    const doublePlan = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/math.ts|variable|doubleValue",
      targetPath: "src/ops/doubleValue.ts",
      preserveReExport: false,
    });
    expect(doublePlan.ok).toBe(true);
    if (!doublePlan.ok) {
      return;
    }
    expect(doublePlan.value.sourceStillReferencesSymbol).toBe(true);

    const doubleApply = applyTransformPlan({ workspaceRoot: workDir, plan: doublePlan.value });
    expect(doubleApply.ok).toBe(true);

    expect(fs.readFileSync(path.join(workDir, "src/math.ts"), "utf8")).toContain(
      'import { doubleValue } from "./ops/doubleValue"',
    );
    expect(fs.readFileSync(path.join(workDir, "src/app.ts"), "utf8")).toContain(
      'import { doubleValue } from "./ops/doubleValue"',
    );

    runTscNoEmit(workDir);
  });

  it("adds both local import and re-export when an exported helper still referenced inside source is moved with preserveReExport: true", () => {
    const workDir = createTempDir("refact-m5-selfref-");
    writeProjectFiles(workDir, {
      "package.json": JSON.stringify({ type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/tags.ts": [
        "export function formatTag(raw: string): string {",
        "  return raw.trim().toLowerCase();",
        "}",
        "",
        "export function buildBadge(raw: string): string {",
        "  return `[${formatTag(raw)}]`;",
        "}",
        "",
      ].join("\n"),
    });

    const planResult = planMoveSymbol({
      workspaceRoot: workDir,
      symbolId: "sym:v1|src/tags.ts|function|formatTag",
      targetPath: "src/formatTag.ts",
      preserveReExport: true,
    });
    expect(planResult.ok).toBe(true);
    if (!planResult.ok) {
      return;
    }
    expect(planResult.value.wasExported).toBe(true);
    expect(planResult.value.sourceStillReferencesSymbol).toBe(true);
    expect(planResult.value.reExport?.targetSpecifier).toBe("./formatTag.js");

    const applyResult = applyTransformPlan({ workspaceRoot: workDir, plan: planResult.value });
    expect(applyResult.ok).toBe(true);

    const sourceAfter = fs.readFileSync(path.join(workDir, "src/tags.ts"), "utf8");
    expect(sourceAfter).toContain('import { formatTag } from "./formatTag.js"');
    expect(sourceAfter).toContain('export { formatTag } from "./formatTag.js"');

    runTscNoEmit(workDir);
  });
});
