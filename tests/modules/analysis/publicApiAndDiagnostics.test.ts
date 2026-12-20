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
