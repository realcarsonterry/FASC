import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

function initGitRepo(repoDir: string): void {
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "FASC Test"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir });
}

function sha256Norm(content: string): string {
  return crypto.createHash("sha256").update(content.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

function toWp(raw: string): WorkspacePath {
  const r = createWorkspacePath(raw);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d !== undefined) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("R4 rework regressions (R4-01 through R4-08)", () => {
  it("R4-01: subdirectory .js files inherit root package.json#type='module' and reflect commonjs<->module switches", async () => {
    const outer = makeTempDir("fasc-r4-01-");
    const repoDir = path.join(outer, "repo");
    const stateRoot = path.join(outer, "state");
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "r4-01", type: "module" }),
      "rootTarget.js": "export const r = 1;\n",
      "rootEntry.js": "import { r } from './rootTarget';\nexport const x = r;\n",
      "src/subTarget.js": "export const s = 2;\n",
      "src/subEntry.js": "import { s } from './subTarget';\nexport const y = s;\n",
    });

    const app = createApplication({ storageMode: "file", stateRoot });
    try {
      const esmRes = await app.analyzeWorkspace({ targetPath: repoDir });
      expect(esmRes.ok).toBe(true);
      if (!esmRes.ok) return;
      // Both root and subdirectory .js files must enforce ESM strict extensions (0 fake edges, 2 unresolved)
      expect(esmRes.value.dependencyGraph.edges).toEqual([]);
      const unresolvedFiles = esmRes.value.unknowns.items
        .filter((u) => u.rawCategory === "js_unresolved_static")
        .map((u) => u.file)
        .sort();
      expect(unresolvedFiles).toEqual(["rootEntry.js", "src/subEntry.js"]);

      // Switching root package.json#type to commonjs must invalidate cache and resolve default extensions
      fs.writeFileSync(
        path.join(repoDir, "package.json"),
        JSON.stringify({ name: "r4-01", type: "commonjs" }),
        "utf8",
      );
      const cjsRes = await app.analyzeWorkspace({ targetPath: repoDir });
      expect(cjsRes.ok).toBe(true);
      if (!cjsRes.ok) return;
      expect(cjsRes.value.dependencyGraph.edges.map((e) => `${e.from} -> ${e.to}`)).toEqual([
        "rootEntry.js -> rootTarget.js",
        "src/subEntry.js -> src/subTarget.js",
      ]);
      expect(cjsRes.value.unknowns.items).toEqual([]);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("R4-02: non-Git content-hash tracks .js/.mjs/.cjs edits so persisted cache never serves stale JS graphs", async () => {
    const outer = makeTempDir("fasc-r4-02-");
    const repoDir = path.join(outer, "nongit-js");
    const stateRoot = path.join(outer, "state");
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "r4-02", type: "module" }),
      "src/b.js": "export const b = 2;\n",
      "src/a.js": "export const a = 1;\n",
    });

    const app = createApplication({ storageMode: "file", stateRoot });
    try {
      const first = await app.analyzeWorkspace({ targetPath: repoDir });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.value.dependencyGraph.edges).toEqual([]);
      expect(first.value.unknowns.summary.total).toBe(0);
      const rev1 = first.value.workspace.revision.value;

      fs.writeFileSync(
        path.join(repoDir, "src/a.js"),
        "import { b } from './b.js';\nexport const a = b + eval('1');\n",
        "utf8",
      );
      const second = await app.analyzeWorkspace({ targetPath: repoDir });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.value.workspace.revision.value).not.toBe(rev1);
      expect(second.value.dependencyGraph.edges.map((e) => `${e.from} -> ${e.to}`)).toEqual([
        "src/a.js -> src/b.js",
      ]);
      expect(second.value.unknowns.summary.total).toBe(1);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("R4-03 & R4-05 & R4-08: mixed TS/JS allowJs deduplicates unknowns/assess/plan, allows explicit TS patch on .js, and fails closed on unavailable multi-project view", async () => {
    const outer = makeTempDir("fasc-r4-03-");
    const repoDir = path.join(outer, "mixed");
    const stateRoot = path.join(outer, "state");
    const legacyContent = "import { h } from './helper.js';\nexport const x = h + eval('1');\n";
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "r4-03", type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowJs: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      }),
      "src/helper.js": "export const h = 1;\n",
      "src/legacy.js": legacyContent,
      "src/app.ts": "import { x } from './legacy.js';\nexport const total: number = x;\n",
    });
    initGitRepo(repoDir);

    const app = createApplication({
      storageMode: "file",
      stateRoot,
      sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      lockCoordinationRoot: path.join(outer, "coord"),
    });
    try {
      // R4-03: analyze must deduplicate unknowns (1 eval_call, not 2!)
      const analyzed = await app.analyzeWorkspace({ targetPath: repoDir, view: "facts" });
      expect(analyzed.ok).toBe(true);
      if (analyzed.ok) {
        expect(analyzed.value.dependencyGraph.summary.fileCount).toBe(3);
        expect(analyzed.value.unknowns.summary.total).toBe(1);
      }

      // R4-05: multi-project workspace where NO project supports 'packages' must return GRAPH_VIEW_UNAVAILABLE
      const pkgView = await app.analyzeWorkspace({ targetPath: repoDir, view: "packages" });
      expect(pkgView.ok).toBe(false);
      if (!pkgView.ok) expect(pkgView.error.code).toBe("GRAPH_VIEW_UNAVAILABLE");

      // R4-03 + R4-08: plan and assess must NOT double-count overlapping allowJs files and must preserve rawFacts
      const planned = await app.planRefactor({ targetPath: repoDir });
      expect(planned.ok).toBe(true);
      if (planned.ok) {
        expect(planned.value.workspaceSummary?.totalFiles).toBe(3);
        expect(planned.value.plan.workOrders.length).toBeLessThanOrEqual(3);
      }

      const assessed = await app.assessArchitecture({ targetPath: repoDir });
      expect(assessed.ok).toBe(true);
      if (assessed.ok) {
        const totalModuleFiles = assessed.value.moduleDependencies.modules.reduce(
          (sum, mod) => sum + mod.fileCount,
          0,
        );
        expect(totalModuleFiles).toBe(3);
      }

      // R4-08: re-reading view: "facts" after plan/assess still succeeds cleanly
      const factsAfter = await app.analyzeWorkspace({ targetPath: repoDir, view: "facts" });
      expect(factsAfter.ok).toBe(true);
      if (factsAfter.ok) expect(factsAfter.value.dependencyGraph.summary.fileCount).toBe(3);

      // R4-03: explicit projectId: "typescript:." patching src/helper.js must NOT be blocked by CROSS_PROJECT_PATCH_BLOCKED
      const helperContent = "export const h = 1;\n";
      const patchRes = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        projectId: "typescript:.",
        dryRun: true,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: toWp("src/helper.js"),
              expectedBeforeFingerprint: sha256Norm(helperContent),
              content: "export const h = 2;\n",
            },
          ],
        },
      });
      expect(patchRes.status).toBe("dry_run_ready");
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("R4-04: standalone self-loop has nestedInCycleId === undefined while self-loop inside multi-node SCC records cycle id", async () => {
    const repoDir = makeTempDir("fasc-r4-04-");
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "r4-04", type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/alone.ts": "import { a } from './alone.js';\nexport const a = 1;\nexport const use = a;\n",
      "src/x.ts": "import { x } from './x.js';\nimport { y } from './y.js';\nexport const x = y + 1;\nexport const u = x;\n",
      "src/y.ts": "import { x } from './x.js';\nexport const y = x + 1;\n",
    });

    const app = createApplication({ storageMode: "memory" });
    try {
      const res = await app.analyzeWorkspace({ targetPath: repoDir, view: "files" });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const alone = res.value.dependencyGraph.selfLoops?.find((s) => s.file === "src/alone.ts");
      const nested = res.value.dependencyGraph.selfLoops?.find((s) => s.file === "src/x.ts");
      const multiCycle = res.value.dependencyGraph.cycles.find((c) => !c.isSelfLoop);
      expect(alone).toBeDefined();
      expect(alone?.nestedInCycleId).toBeUndefined();
      expect(nested?.nestedInCycleId).toBe(multiCycle?.id);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("R4-06 & R4-07: handles var-hoisted/switch/named-class require shadowing, excludes node_modules/dist from files, and resolves directory package.json#main", async () => {
    const repoDir = makeTempDir("fasc-r4-06-07-");
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "r4-06-07", type: "commonjs" }),
      "node_modules/fake-pkg/index.js": "module.exports = 1;\n",
      "dist/bundle.js": "module.exports = 2;\n",
      "src/pkgdir/package.json": JSON.stringify({ name: "pkgdir", main: "./lib" }),
      "src/pkgdir/lib/index.js": "module.exports = { ok: true };\n",
      "src/entry.js": [
        "const extPkg = require('../node_modules/fake-pkg/index.js');",
        "const distFile = require('../dist/bundle.js');",
        "const dirMain = require('./pkgdir');",
        "function hoistedVar() { if (true) { var require = (p) => p; } return require('./fake-var'); }",
        "function switchCase(x) { switch (x) { case 1: const require = (p) => p; return require('./fake-case'); } }",
        "const C = class require { m() { return require('./fake-class'); } };",
        "module.exports = { extPkg, distFile, dirMain, hoistedVar, switchCase, C };",
        "",
      ].join("\n"),
    });

    const app = createApplication({ storageMode: "memory" });
    try {
      const res = await app.analyzeWorkspace({ targetPath: repoDir });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      // R4-07: node_modules & dist must NOT appear in dependencyGraph.files or edges; pkgdir main='./lib' must resolve to index.js
      expect(res.value.dependencyGraph.files.map((f) => f.path)).toEqual([
        "src/entry.js",
        "src/pkgdir/lib/index.js",
      ]);
      expect(res.value.dependencyGraph.edges.map((e) => `${e.from} -> ${e.to}`)).toEqual([
        "src/entry.js -> src/pkgdir/lib/index.js",
      ]);
      // R4-06: all 3 shadowed require forms produce 0 unknowns
      expect(res.value.unknowns.items).toEqual([]);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("R4v rework: deduplicates cross-rawCategory TS/JS unknowns, blocks python:. patching same-root .js (R4v-01), remaps multi-project selfLoop nestedInCycleId (R4v-02), and handles switch fallthrough shadowing (R4v-03)", async () => {
    const outer = makeTempDir("fasc-r4v-rework-");
    const mixedDir = path.join(outer, "mixed-r4v");
    const pyJsDir = path.join(outer, "py-js-same-root");
    writeFiles(mixedDir, {
      "package.json": JSON.stringify({ name: "r4v-mixed", type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowJs: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      }),
      "src/legacy.js": [
        "import './nope.js';",
        "export const a = Reflect.get({}, 'x');",
        "export const b = new Proxy({}, {});",
        "export const c = eval('1');",
        "",
      ].join("\n"),
      "src/x.ts": "import { x } from './x.js';\nimport { y } from './y.js';\nexport const x = y + 1;\nexport const u = x;\n",
      "src/y.ts": "import { x } from './x.js';\nexport const y = x + 1;\n",
      "public/js/widget.js": [
        "export function switchFallthrough(n) {",
        "  switch (n) { case 1: const require = (p) => p; case 2: return require('./fake-fallthrough'); }",
        "}",
        "export const w = eval('2');",
        "",
      ].join("\n"),
    });

    const jsHelper = "export const helper = 1;\n";
    writeFiles(pyJsDir, {
      "pyproject.toml": '[project]\nname = "pyjs"\nversion = "0.1.0"\n',
      "package.json": JSON.stringify({ name: "pyjs", type: "module" }),
      "app.py": "def run():\n    return 1\n",
      "helper.js": jsHelper,
    });
    initGitRepo(pyJsDir);

    const app = createApplication({
      storageMode: "memory",
      sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      lockCoordinationRoot: path.join(outer, "coord"),
    });
    try {
      // R4-03 + R4v-02 + R4v-03: 4 unknowns in src/legacy.js + 1 eval in public/js/widget.js = 5 total (NOT 8!)
      const analyzed = await app.analyzeWorkspace({ targetPath: mixedDir, view: "files" });
      expect(analyzed.ok).toBe(true);
      if (!analyzed.ok) return;
      expect(analyzed.value.unknowns.summary.total).toBe(5);
      // R4v-03: switch fallthrough const require produces 0 js_unresolved_require
      expect(
        analyzed.value.unknowns.items.some((u) => u.rawCategory === "js_unresolved_require"),
      ).toBe(false);
      // R4v-02: selfLoops[].nestedInCycleId must match a real prefixed id in cycles[]
      const xSelf = analyzed.value.dependencyGraph.selfLoops?.find((s) => s.file === "src/x.ts");
      const cycleIds = new Set(analyzed.value.dependencyGraph.cycles.map((c) => c.id));
      expect(xSelf?.nestedInCycleId).toBeDefined();
      expect(xSelf?.nestedInCycleId && cycleIds.has(xSelf.nestedInCycleId)).toBe(true);

      // R4v-01: python:. MUST NOT be allowed to patch same-root helper.js
      const pyPatch = await app.executeSafeRefactorStep({
        targetPath: pyJsDir,
        projectId: "python:.",
        dryRun: true,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: toWp("helper.js"),
              expectedBeforeFingerprint: sha256Norm(jsHelper),
              content: "export const {{{ BROKEN\n",
            },
          ],
        },
      });
      expect(pyPatch.status).toBe("blocked");
      if (pyPatch.status === "blocked") {
        expect(pyPatch.reason.code).toBe("CROSS_PROJECT_PATCH_BLOCKED");
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);
});
