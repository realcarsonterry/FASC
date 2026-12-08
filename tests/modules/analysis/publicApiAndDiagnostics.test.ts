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
