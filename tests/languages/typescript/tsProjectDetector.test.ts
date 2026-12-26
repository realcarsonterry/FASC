import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTypeScriptLanguageAdapter } from "../../../src/languages/typescript/public.js";

const tempDirs: string[] = [];

function createTempRepo(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-ts-detector-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("languages/typescript project detector (monorepo & fallback tsconfig)", () => {
  const detector = createTypeScriptLanguageAdapter().detector;

  it("discovers subpackages in a pnpm-workspace.yaml monorepo even when root package.json omits workspaces", async () => {
    const root = createTempRepo({
      "package.json": JSON.stringify({ name: "pnpm-mono", private: true }),
      "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "packages/core/package.json": JSON.stringify({ name: "@mono/core" }),
      "packages/core/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "packages/core/tsconfig.lib.json": JSON.stringify({ extends: "./tsconfig.json" }),
      "packages/angular-devtools/package.json": JSON.stringify({ name: "@mono/angular-devtools" }),
      "packages/angular-devtools/tsconfig.lib.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "packages/angular-devtools/src/panel.ts": "export const panel = 1;\n",
      // Stray non-package directory with tsconfig.lib.json must not be promoted without package.json
      "scripts/stray/tsconfig.lib.json": JSON.stringify({ compilerOptions: { strict: true } }),
    });

    const detected = await detector.detectProjects({ workspaceRootAbs: root });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;

    expect(detected.value.map((unit) => unit.projectId)).toEqual([
      "typescript:.",
      "typescript:packages/angular-devtools#tsconfig.lib.json",
      "typescript:packages/core",
    ]);
    const angularUnit = detected.value.find(
      (unit) => unit.rootPath === "packages/angular-devtools",
    );
    expect(angularUnit?.configFiles).toEqual(["packages/angular-devtools/tsconfig.lib.json"]);
  });

  it("discovers subpackages when root tsconfig.json declares project references with comments", async () => {
    const root = createTempRepo({
      "package.json": JSON.stringify({ name: "refs-mono", private: true }),
      "tsconfig.json": [
        "{",
        "  // Project references root",
        "  \"files\": [],",
        "  \"references\": [",
        "    { \"path\": \"./packages/api\" },",
        "  ],",
        "}",
      ].join("\n"),
      "packages/api/package.json": JSON.stringify({ name: "@refs/api" }),
      "packages/api/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
    });

    const detected = await detector.detectProjects({ workspaceRootAbs: root });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;

    expect(detected.value.map((unit) => unit.projectId)).toEqual([
      "typescript:.",
      "typescript:packages/api",
    ]);
  });

  it("keeps single-project repos scoped to root tsconfig.json without scanning arbitrary subdirectories", async () => {
    const root = createTempRepo({
      "package.json": JSON.stringify({ name: "single-app" }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "examples/demo/package.json": JSON.stringify({ name: "demo" }),
      "examples/demo/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
    });

    const detected = await detector.detectProjects({ workspaceRootAbs: root });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;

    expect(detected.value.map((unit) => unit.projectId)).toEqual(["typescript:."]);
  });
});
