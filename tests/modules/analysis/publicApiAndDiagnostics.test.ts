import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import {
  captureTsPublicApi as capturePublicApi,
  collectTsTypeDiagnostics as collectTypeDiagnostics,
} from "../../helpers/openTsAnalysis.js";

const FIXTURE_DIR = path.resolve(process.cwd(), "fixtures/messy-monolith");
const tempDirs: string[] = [];

function copyFixtureToTemp(prefix: string): string {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(target);
  fs.cpSync(FIXTURE_DIR, target, { recursive: true });
  return target;
}

function createTempWorkspace(
  prefix: string,
  files: Readonly<Record<string, string>>,
): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

describe("analysis/public API snapshot and compiler diagnostics", () => {
  it("produces byte-for-byte identical Public API snapshots across two different temp directories", async () => {
    const copyA = copyFixtureToTemp("refact-pubapi-alpha-");
    const copyB = copyFixtureToTemp("refact-pubapi-beta-");

    const snapA = await capturePublicApi({ targetPath: copyA });
    const snapB = await capturePublicApi({ targetPath: copyB });
    expect(snapA.ok && snapB.ok).toBe(true);
    if (!snapA.ok || !snapB.ok) return;

    const jsonA = JSON.stringify(snapA.value, null, 2);
    const jsonB = JSON.stringify(snapB.value, null, 2);

    expect(jsonA).toBe(jsonB);
    expect(jsonA).not.toContain(copyA);
    expect(jsonA).not.toContain(copyA.replaceAll("\\", "/"));
    expect(jsonB).not.toContain(copyB);
    expect(jsonB).not.toContain(copyB.replaceAll("\\", "/"));

    expect(snapA.value.entryFiles).toEqual(["src/index.ts"]);
    expect(snapA.value.analyzer.version.length).toBeGreaterThan(0);
    expect(snapA.value.configFingerprint.hash).toMatch(/^[0-9a-f]{16}$/);

    const calcEntry = snapA.value.exports.find((item) => item.name === "calculateOrderTotal");
    expect(calcEntry?.category).toBe("value");
    expect(calcEntry?.reExportSource).toEqual({
      fromFile: "src/godService.ts",
      externalSpecifier: null,
      originalName: "calculateOrderTotal",
    });

    const typeEntry = snapA.value.exports.find((item) => item.name === "OrderPricingInput");
    expect(typeEntry?.category).toBe("type");
    expect(typeEntry?.signature).toContain("subtotal");
    expect(typeEntry?.reExportSource?.fromFile).toBe("src/godService.ts");
  });

  it("sanitizes TypeScript-generated cross-file import() absolute paths inside inferred signatures", async () => {
    const files = {
      "src/internal/model.ts": "export interface SecretBox { code: number; }\n",
      "src/factory.ts": [
        "import type { SecretBox } from './internal/model.ts';",
        "export function makeBox(): SecretBox { return { code: 7 }; }",
      ].join("\n"),
      "src/index.ts": "export { makeBox } from './factory.ts';\n",
    };

    const dirA = createTempWorkspace("refact-sig-one-", files);
    const dirB = createTempWorkspace("refact-sig-two-", files);

    const snapA = await capturePublicApi({ targetPath: dirA });
    const snapB = await capturePublicApi({ targetPath: dirB });
    expect(snapA.ok && snapB.ok).toBe(true);
    if (!snapA.ok || !snapB.ok) return;

    const jsonA = JSON.stringify(snapA.value);
    const jsonB = JSON.stringify(snapB.value);
    expect(jsonA).toBe(jsonB);
    expect(jsonA).not.toContain("refact-sig-one");
    expect(jsonB).not.toContain("refact-sig-two");
  });

  it("fails closed with PUBLIC_API_ENTRY_NOT_FOUND when no entry file exists or explicit entry is missing", async () => {
    const noEntryRoot = createTempWorkspace("refact-no-entry-", {
      "src/internal.ts": "export const value = 1;\n",
    });

    const autoResult = await capturePublicApi({ targetPath: noEntryRoot });
    expect(autoResult.ok).toBe(false);
    if (!autoResult.ok) {
      expect(autoResult.error.code).toBe("PUBLIC_API_ENTRY_NOT_FOUND");
    }

    const missingPath = createWorkspacePath("src/nonexistent.ts");
    expect(missingPath.ok).toBe(true);
    if (!missingPath.ok) return;

    const explicitMissing = await capturePublicApi(
      { targetPath: noEntryRoot },
      { entryFiles: [missingPath.value] },
    );
    expect(explicitMissing.ok).toBe(false);
    if (!explicitMissing.ok) {
      expect(explicitMissing.error.code).toBe("PUBLIC_API_ENTRY_NOT_FOUND");
    }
  });

  it("names uncovered deep exports under auto and protects every module under all-exports (D-01)", async () => {
    const root = createTempWorkspace("refact-deep-coverage-", {
      "src/index.ts": "export { alpha } from './alpha.ts';\n",
      "src/alpha.ts": "export const alpha = 1;\n",
      "src/deep/beta.ts": "export const beta = 2;\nexport const gamma = 3;\n",
    });

    const auto = await capturePublicApi({ targetPath: root });
    expect(auto.ok).toBe(true);
    if (!auto.ok) return;
    expect(auto.value.coverage.protectedCount).toBe(1);
    expect(auto.value.coverage.discoveredCount).toBe(4);
    expect(auto.value.coverage.uncoveredExports).toEqual([
      "src/deep/beta.ts::beta",
      "src/deep/beta.ts::gamma",
    ]);
    expect(auto.value.coverage.limitations.join(" ")).toContain("NOT protected");

    const strict = await capturePublicApi({ targetPath: root }, { scope: { mode: "all-exports" } });
    expect(strict.ok).toBe(true);
    if (!strict.ok) return;
    expect(strict.value.coverage.uncoveredExports ?? []).toEqual([]);
    expect(strict.value.exports.map((entry) => `${entry.entryFile}::${entry.name}`).sort()).toEqual([
      "src/alpha.ts::alpha",
      "src/deep/beta.ts::beta",
      "src/deep/beta.ts::gamma",
      "src/index.ts::alpha",
    ]);
  });

  it("refuses an application-type project with PUBLIC_API_APPLICATION_MODE instead of inventing a scope (D-04)", async () => {
    const root = createTempWorkspace("refact-application-", {
      "src/server.ts": "export const start = (): void => {};\n",
    });
    const result = await capturePublicApi({ targetPath: root }, { scope: { mode: "application" } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PUBLIC_API_APPLICATION_MODE");
    expect(result.error.message).toContain("application");
  });

  it("fails closed with PUBLIC_API_SCOPE_INDETERMINATE for conditional/dist package exports and names callable parameters", async () => {
    const root = createTempWorkspace("refact-conditional-exports-", {
      "package.json": JSON.stringify({
        name: "conditional-lib",
        exports: { ".": { import: "./dist/index.js", require: "./dist/index.cjs" } },
      }),
      "src/index.ts": "export const value = 1;\n",
    });
    const result = await capturePublicApi(
      { targetPath: root },
      { scope: { mode: "package-exports" } },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PUBLIC_API_SCOPE_INDETERMINATE");
    expect(result.error.message).toContain("./dist/index.js");
    expect(result.error.message).toContain("--public-api-mode explicit-entries");
    expect(result.error.message).toContain("publicApiMode");
  });

  it("auto-discovers a TSX index entry (src/index.tsx) without explicit parameters", async () => {
    const root = createTempWorkspace("refact-tsx-entry-", {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          jsx: "react-jsx",
          noEmit: true,
        },
        include: ["src"],
      }),
      "src/index.tsx": "export const App = (): string => 'app';\n",
    });
    const result = await capturePublicApi({ targetPath: root });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.scope.mode).toBe("auto");
    expect(result.value.scope.entryFiles).toContain("src/index.tsx");
    expect(result.value.exports.map((entry) => entry.name)).toContain("App");
  });

  it("freezes the logical scope for explicit multi-entry baselines: deleting an entry fails closed while new in-scope source files stay allowed", async () => {
    const root = createTempWorkspace("refact-frozen-multi-entry-", {
      "src/index.ts": "export { alpha } from './alpha.ts';\n",
      "src/alpha.ts": "export const alpha = 1;\n",
      "src/lib.ts": "export const lib = 2;\n",
    });
    const entryPath = (raw: string) => {
      const parsed = createWorkspacePath(raw);
      if (!parsed.ok) throw new Error(parsed.error.message);
      return parsed.value;
    };
    const baseline = await capturePublicApi(
      { targetPath: root },
      {
        scope: {
          mode: "explicit-entries",
          entries: [entryPath("src/index.ts"), entryPath("src/lib.ts")],
        },
      },
    );
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    expect(baseline.value.scope.mode).toBe("explicit-entries");
    expect(baseline.value.scope.entryFiles).toHaveLength(2);

    // A NEW source file inside the project is not a scope shrink: the frozen LOGICAL scope
    // (not a physical file list) must keep the candidate comparable.
    fs.writeFileSync(path.join(root, "src/extra.ts"), "export const extra = 3;\n", "utf8");
    const withNewFile = await capturePublicApi(
      { targetPath: root },
      { frozenScope: baseline.value.scope },
    );
    expect(withNewFile.ok).toBe(true);

    // Deleting a baseline entry inside the frozen scope must fail closed, never silently shrink.
    fs.rmSync(path.join(root, "src/lib.ts"));
    const removed = await capturePublicApi(
      { targetPath: root },
      { frozenScope: baseline.value.scope },
    );
    expect(removed.ok).toBe(false);
    if (removed.ok) return;
    expect(removed.error.code).toBe("PUBLIC_API_SCOPE_ENTRY_REMOVED");
    expect(removed.error.message).toContain("src/lib.ts");
  });

  it("protects same-file alias exports keys as distinct logical entries and refuses alias deletion inside the frozen scope (R2-01)", async () => {
    const pkg = (exports: Record<string, string>) =>
      JSON.stringify({ name: "alias-lib", version: "1.0.0", private: true, type: "module", exports });
    const root = createTempWorkspace("refact-alias-subpath-", {
      "package.json": pkg({ ".": "./src/index.ts", "./alias": "./src/index.ts" }),
      "src/index.ts": "export function alpha(): number { return 1; }\n",
    });

    // (a) Two resolvable keys pointing at the SAME file are two distinct logical entries.
    const baseline = await capturePublicApi({ targetPath: root });
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    expect(baseline.value.scope.logicalEntries).toEqual([".", "./alias"]);
    expect(
      baseline.value.exports.map((entry) => `${entry.identity.scopeId}::${entry.identity.qualifiedName}`),
    ).toEqual([".::alpha", "./alias::alpha"]);
    expect(baseline.value.scope.entryFiles).toEqual(["src/index.ts"]);

    // (b) Deleting the './alias' key inside the frozen baseline scope fails closed.
    fs.writeFileSync(path.join(root, "package.json"), pkg({ ".": "./src/index.ts" }));
    const shrunk = await capturePublicApi({ targetPath: root }, { frozenScope: baseline.value.scope });
    expect(shrunk.ok).toBe(false);
    if (shrunk.ok) return;
    expect(shrunk.error.code).toBe("PUBLIC_API_SCOPE_ENTRY_REMOVED");
    expect(shrunk.error.message).toContain("./alias");

    // (c) Moving the declaration behind UNCHANGED keys keeps identities stable and comparable.
    fs.writeFileSync(path.join(root, "package.json"), pkg({ ".": "./src/moved.ts", "./alias": "./src/moved.ts" }));
    fs.writeFileSync(path.join(root, "src/moved.ts"), "export function alpha(): number { return 1; }\n");
    fs.rmSync(path.join(root, "src/index.ts"));
    const moved = await capturePublicApi({ targetPath: root }, { frozenScope: baseline.value.scope });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.value.scope.logicalEntries).toEqual([".", "./alias"]);
    expect(
      moved.value.exports.map((entry) => `${entry.identity.scopeId}::${entry.identity.qualifiedName}`),
    ).toEqual([".::alpha", "./alias::alpha"]);
    expect(moved.value.scopeFingerprint).toBe(baseline.value.scopeFingerprint);
    expect(
      moved.value.exports.map((entry) => entry.comparisonSignature),
    ).toEqual(baseline.value.exports.map((entry) => entry.comparisonSignature));
  });

  it("tracks per-export coverage for partial re-exports, alias re-exports, star re-exports and multi-key ratios (B1)", async () => {
    const paymentSource = [
      "export function pay(cents: number): number { return cents; }",
      "export function refund(cents: number): number { return cents; }",
      "export function cancel(id: string): boolean { return id.length > 0; }",
      "",
    ].join("\n");

    // (a) Partial named re-export: only `pay` is protected; `refund` and `cancel` stay uncovered.
    const partialRoot = createTempWorkspace("refact-b1-partial-", {
      "src/payment.ts": paymentSource,
      "src/index.ts": "export { pay } from './payment.ts';\n",
    });
    const partialAuto = await capturePublicApi({ targetPath: partialRoot });
    expect(partialAuto.ok).toBe(true);
    if (!partialAuto.ok) return;
    expect(partialAuto.value.coverage.uncoveredExports).toEqual([
      "src/payment.ts::cancel",
      "src/payment.ts::refund",
    ]);

    // (b) Alias re-export covers the underlying `pay` binding while leaving `refund` and `cancel` uncovered.
    const aliasRoot = createTempWorkspace("refact-b1-alias-", {
      "src/payment.ts": paymentSource,
      "src/index.ts": "export { pay as makePayment } from './payment.ts';\n",
    });
    const aliasAuto = await capturePublicApi({ targetPath: aliasRoot });
    expect(aliasAuto.ok).toBe(true);
    if (!aliasAuto.ok) return;
    expect(aliasAuto.value.coverage.uncoveredExports).toEqual([
      "src/payment.ts::cancel",
      "src/payment.ts::refund",
    ]);

    // (c) Star re-export covers every binding in payment.ts.
    const starRoot = createTempWorkspace("refact-b1-star-", {
      "src/payment.ts": paymentSource,
      "src/index.ts": "export * from './payment.ts';\n",
    });
    const starAuto = await capturePublicApi({ targetPath: starRoot });
    expect(starAuto.ok).toBe(true);
    if (!starAuto.ok) return;
    expect(starAuto.value.coverage.uncoveredExports ?? []).toEqual([]);

    // (d) Multiple logical exports keys sharing one file must not inflate protectedCount above unique bindings.
    const multiKeyRoot = createTempWorkspace("refact-b1-multikey-", {
      "package.json": JSON.stringify({
        name: "multikey-lib",
        type: "module",
        exports: { ".": "./src/index.ts", "./alias": "./src/index.ts" },
      }),
      "src/index.ts": "export const alpha = 1;\n",
      "src/deep.ts": "export const beta = 2;\n",
    });
    const multiKeyAuto = await capturePublicApi({ targetPath: multiKeyRoot });
    expect(multiKeyAuto.ok).toBe(true);
    if (!multiKeyAuto.ok) return;
    expect(multiKeyAuto.value.exportCount).toBe(2);
    expect(multiKeyAuto.value.coverage.protectedCount).toBe(1);
    expect(multiKeyAuto.value.coverage.discoveredCount).toBe(2);
    expect(multiKeyAuto.value.coverage.uncoveredExports).toEqual(["src/deep.ts::beta"]);
  });

  it("enforces package exports keys in all-exports, separates key/module namespaces and rejects indeterminate contracts (B3)", async () => {
    const pkg = (exports?: unknown) =>
      JSON.stringify({
        name: "b3-lib",
        version: "1.0.0",
        private: true,
        type: "module",
        ...(exports !== undefined ? { exports } : {}),
      });

    // (a) Strict all-exports must protect BOTH package keys and source modules, never missing a baseline key deletion.
    const strictRoot = createTempWorkspace("refact-b3-strict-", {
      "package.json": pkg({ ".": "./src/index.ts", "./alias": "./src/index.ts" }),
      "src/index.ts": "export function alpha(): number { return 1; }\n",
    });
    const strictBase = await capturePublicApi(
      { targetPath: strictRoot },
      { scope: { mode: "all-exports" } },
    );
    expect(strictBase.ok).toBe(true);
    if (!strictBase.ok) return;
    expect(strictBase.value.scope.logicalEntries).toEqual([".", "./alias", "module:./src"]);

    fs.writeFileSync(path.join(strictRoot, "package.json"), pkg({ ".": "./src/index.ts" }));
    const strictShrunk = await capturePublicApi(
      { targetPath: strictRoot },
      { frozenScope: strictBase.value.scope },
    );
    expect(strictShrunk.ok).toBe(false);
    if (!strictShrunk.ok) {
      expect(strictShrunk.error.code).toBe("PUBLIC_API_SCOPE_ENTRY_REMOVED");
      expect(strictShrunk.error.message).toContain("./alias");
    }

    // (b) Disappearing package key `./src` must NOT be masked by the file-derived index fallback for `src/index.ts`.
    const maskRoot = createTempWorkspace("refact-b3-mask-", {
      "package.json": pkg({ "./src": "./src/index.ts" }),
      "src/index.ts": "export function alpha(): number { return 1; }\n",
    });
    const maskBase = await capturePublicApi({ targetPath: maskRoot });
    expect(maskBase.ok).toBe(true);
    if (!maskBase.ok) return;
    expect(maskBase.value.scope.logicalEntries).toEqual(["./src"]);

    fs.writeFileSync(path.join(maskRoot, "package.json"), pkg());
    const maskCandidate = await capturePublicApi(
      { targetPath: maskRoot },
      { frozenScope: maskBase.value.scope },
    );
    expect(maskCandidate.ok).toBe(false);
    if (!maskCandidate.ok) {
      expect(maskCandidate.error.code).toBe("PUBLIC_API_SCOPE_ENTRY_REMOVED");
      expect(maskCandidate.error.message).toContain("./src");
    }

    // (c) Conditional exports without a default branch, with null exclusion, or multi-file targets must fail closed in auto, package-exports, and all-exports.
    for (const badExports of [
      { ".": { development: "./src/index.ts" } },
      { ".": { import: "./src/index.ts", require: null } },
      { ".": { node: "./src/index.ts", browser: "./src/browser.ts" } },
    ]) {
      const condRoot = createTempWorkspace("refact-b3-cond-", {
        "package.json": pkg(badExports),
        "src/index.ts": "export const a = 1;\n",
        "src/browser.ts": "export const a = 2;\n",
      });
      for (const mode of ["auto", "package-exports", "all-exports"] as const) {
        const res = await capturePublicApi({ targetPath: condRoot }, { scope: { mode } });
        expect(res.ok, `mode=${mode} exports=${JSON.stringify(badExports)}`).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("PUBLIC_API_SCOPE_INDETERMINATE");
        }
      }
    }

    // (d) Same-named package key `./src` and module entry `module:./src` stay distinct in all-exports with zero collision.
    const sameNameRoot = createTempWorkspace("refact-b3-samename-", {
      "package.json": pkg({ "./src": "./src/index.ts" }),
      "src/index.ts": "export const a = 1;\n",
    });
    const sameNameAll = await capturePublicApi(
      { targetPath: sameNameRoot },
      { scope: { mode: "all-exports" } },
    );
    expect(sameNameAll.ok).toBe(true);
    if (!sameNameAll.ok) return;
    expect(sameNameAll.value.scope.logicalEntries).toEqual(["./src", "module:./src"]);
    expect(
      sameNameAll.value.exports.map((entry) => `${entry.identity.scopeId}::${entry.identity.qualifiedName}`),
    ).toEqual(["./src::a", "module:./src::a"]);

    // (e) package-exports mode also blocks alias deletion inside the frozen baseline scope.
    const pkgModeRoot = createTempWorkspace("refact-b3-pkgmode-", {
      "package.json": pkg({ ".": "./src/index.ts", "./alias": "./src/index.ts" }),
      "src/index.ts": "export function alpha(): number { return 1; }\n",
    });
    const pkgBase = await capturePublicApi(
      { targetPath: pkgModeRoot },
      { scope: { mode: "package-exports" } },
    );
    expect(pkgBase.ok).toBe(true);
    if (!pkgBase.ok) return;
    fs.writeFileSync(path.join(pkgModeRoot, "package.json"), pkg({ ".": "./src/index.ts" }));
    const pkgShrunk = await capturePublicApi(
      { targetPath: pkgModeRoot },
      { frozenScope: pkgBase.value.scope },
    );
    expect(pkgShrunk.ok).toBe(false);
    if (!pkgShrunk.ok) {
      expect(pkgShrunk.error.code).toBe("PUBLIC_API_SCOPE_ENTRY_REMOVED");
      expect(pkgShrunk.error.message).toContain("./alias");
    }
  });

  it("fails closed with PUBLIC_API_SCOPE_INDETERMINATE on unreadable, invalid JSON, or non-object package.json while allowing explicit-entries (R2)", async () => {
    const cases: readonly { readonly label: string; readonly setup: (root: string) => void }[] = [
      {
        label: "invalid-json",
        setup: (root) => {
          fs.writeFileSync(path.join(root, "package.json"), "{ invalid json", "utf8");
        },
      },
      {
        label: "non-object-json",
        setup: (root) => {
          fs.writeFileSync(path.join(root, "package.json"), "[]\n", "utf8");
        },
      },
      {
        label: "unreadable-dir",
        setup: (root) => {
          fs.mkdirSync(path.join(root, "package.json"), { recursive: true });
        },
      },
    ];
    const indexPath = createWorkspacePath("src/index.ts");
    expect(indexPath.ok).toBe(true);
    if (!indexPath.ok) return;

    for (const item of cases) {
      const root = createTempWorkspace(`refact-pkg-${item.label}-`, {
        "src/index.ts": "export const value = 1;\n",
      });
      item.setup(root);
      for (const mode of ["auto", "package-exports", "all-exports"] as const) {
        const res = await capturePublicApi({ targetPath: root }, { scope: { mode } });
        expect(res.ok, `${item.label}:${mode}`).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe("PUBLIC_API_SCOPE_INDETERMINATE");
          expect(res.error.message).toContain("--public-api-mode explicit-entries");
        }
      }
      const explicit = await capturePublicApi(
        { targetPath: root },
        { scope: { mode: "explicit-entries", entries: [indexPath.value] } },
      );
      expect(explicit.ok, `${item.label}:explicit-entries`).toBe(true);
    }
  });

  it("fails closed with PUBLIC_API_SCOPE_INDETERMINATE when a package.json exports subpath key contains a wildcard '*' even if its target does not (R2v-05)", async () => {
    const root = createTempWorkspace("refact-pkg-wildcard-key-", {
      "package.json": JSON.stringify({
        name: "wildcard-key-lib",
        version: "1.0.0",
        private: true,
        type: "module",
        exports: {
          "./*": "./src/index.ts",
        },
      }),
      "src/index.ts": "export const value = 1;\n",
    });

    for (const mode of ["auto", "package-exports", "all-exports"] as const) {
      const res = await capturePublicApi({ targetPath: root }, { scope: { mode } });
      expect(res.ok, `wildcard-key:${mode}`).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("PUBLIC_API_SCOPE_INDETERMINATE");
        expect(res.error.message).toContain("./*");
        expect(res.error.message).toContain("--public-api-mode explicit-entries");
      }
    }

    const indexPath = createWorkspacePath("src/index.ts");
    expect(indexPath.ok).toBe(true);
    if (!indexPath.ok) return;
    const explicit = await capturePublicApi(
      { targetPath: root },
      { scope: { mode: "explicit-entries", entries: [indexPath.value] } },
    );
    expect(explicit.ok).toBe(true);
  });

  it("reports zero diagnostics on healthy fixture and captures exact TS error code and 1-based position on injected type error", async () => {
    const clean = await collectTypeDiagnostics({ targetPath: FIXTURE_DIR });
    expect(clean.ok).toBe(true);
    if (!clean.ok) return;
    expect(clean.value.summary.errorCount).toBe(0);
    expect(clean.value.diagnostics).toEqual([]);

    const brokenRoot = copyFixtureToTemp("refact-diag-");
    fs.writeFileSync(
      path.join(brokenRoot, "src/broken.ts"),
      [
        "export function okFn(): number { return 1; }",
        "export const brokenValue: number = 'definitely-not-a-number';",
      ].join("\n"),
      "utf8",
    );

    const broken = await collectTypeDiagnostics({ targetPath: brokenRoot });
    expect(broken.ok).toBe(true);
    if (!broken.ok) return;

    expect(broken.value.summary.errorCount).toBe(1);
    const first = broken.value.diagnostics[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.code).toBe(2322);
    expect(first.category).toBe("error");
    expect(first.file).toBe("src/broken.ts");
    expect(first.position).toEqual({ line: 2, column: 14 });
    expect(first.message).not.toContain(brokenRoot);
  });
});
