import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../../src/languages/typescript/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(rootDir: string, files: Readonly<Record<string, string>>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

function initGitRepo(repoDir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Fasc Task10"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "task10@fasc.local"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "chore: task 10 fixture"], { cwd: repoDir, stdio: "ignore" });
}

function toWp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid workspace path: ${raw}`);
  return res.value;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTsMultiViewRepo(): { readonly repoDir: string; readonly stateRoot: string } {
  const outer = makeTempDir("fasc-t10-ts-");
  const repoDir = path.join(outer, "repo");
  const stateRoot = path.join(outer, "state");
  writeFiles(repoDir, {
    "package.json": JSON.stringify({ name: "t10-ts", type: "module" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
      },
      include: ["src/**/*.ts"],
    }),
    "src/poly.ts": "globalThis.__t10_poly = true;\n",
    "src/target.ts": "export const val = 1;\nexport interface Shape { readonly id: string; }\n",
    "src/typeOnly.ts": "export type PureType = { readonly x: number };\n",
    "src/dyn.ts": "export const loaded = 42;\n",
    "src/a.ts": [
      "import './poly.js';",
      "import { val } from './target.js';",
      "import type { Shape } from './target.js';",
      "import type { PureType } from './typeOnly.js';",
      "import { b } from './b.js';",
      "import { aSelf } from './a.js';",
      "export const aSelf = 1;",
      "export async function run(s: Shape, p: PureType): Promise<number> {",
      "  const mod = await import('./dyn.js');",
      "  return val + b + aSelf + mod.loaded + s.id.length + p.x;",
      "}",
      "",
    ].join("\n"),
    "src/b.ts": "import { aSelf } from './a.js';\nexport const b = aSelf + 1;\n",
  });
  initGitRepo(repoDir);
  return { repoDir, stateRoot };
}

function unwrapOk<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(`Expected ok result: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

describe("M32 Task 10: dependency facts, graph views, unknowns truncation safety, and cache", () => {
  it("separates TS facts/files/runtime views, dynamic literals, nested self-loops, and rejects unavailable packages view", async () => {
    const { repoDir, stateRoot } = createTsMultiViewRepo();
    const app = createApplication({
      storageMode: "file",
      stateRoot,
      languageAdapters: [createTypeScriptLanguageAdapter()],
    });
    try {
      unwrapOk(await app.analyzeWorkspace({ targetPath: repoDir }));

      const factsView = unwrapOk(await app.analyzeWorkspace({ targetPath: repoDir, view: "facts" }));
      const filesView = unwrapOk(await app.analyzeWorkspace({ targetPath: repoDir, view: "files" }));
      const runtimeView = unwrapOk(await app.analyzeWorkspace({ targetPath: repoDir, view: "runtime" }));
      const packagesView = await app.analyzeWorkspace({ targetPath: repoDir, view: "packages" });

      expect(packagesView.ok).toBe(false);
      if (!packagesView.ok) expect(packagesView.error.code).toBe("GRAPH_VIEW_UNAVAILABLE");

      const factsEdges = factsView.dependencyGraph.edges;
      expect(factsEdges.find((e) => e.from === "src/a.ts" && e.to === "src/poly.ts")?.detail?.sideEffectOnly).toBe(true);
      expect(factsEdges.find((e) => e.from === "src/a.ts" && e.to === "src/dyn.ts")?.detail?.form).toBe("dynamic");
      expect(
        factsEdges.filter((e) => e.from === "src/a.ts" && e.to === "src/target.ts").map((e) => e.kind),
      ).toEqual(["runtime", "type-only"]);

      const targetFileEdges = filesView.dependencyGraph.edges.filter(
        (e) => e.from === "src/a.ts" && e.to === "src/target.ts",
      );
      expect(targetFileEdges).toHaveLength(1);
      expect(targetFileEdges[0]?.edgeKinds).toEqual(["runtime", "type-only"]);

      expect(
        runtimeView.dependencyGraph.edges.some((e) => e.from === "src/a.ts" && e.to === "src/typeOnly.ts"),
      ).toBe(false);

      expect(filesView.dependencyGraph.cycles).toHaveLength(1);
      const selfLoop = filesView.dependencyGraph.selfLoops?.find((s) => s.file === "src/a.ts");
      expect(selfLoop?.nestedInCycleId).toBe(filesView.dependencyGraph.cycles[0]?.id);

      const factsWarm = unwrapOk(await app.analyzeWorkspace({ targetPath: repoDir, view: "facts" }));
      expect(factsWarm.dependencyGraph).toEqual(factsView.dependencyGraph);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("emits first-class Go package edges, rejects files view as GRAPH_VIEW_UNAVAILABLE, and discloses cgo defaults", async () => {
    const outer = makeTempDir("fasc-t10-go-");
    const repoDir = path.join(outer, "repo");
    const stateRoot = path.join(outer, "state");
    writeFiles(repoDir, {
      "go.mod": "module example.com/t10go\n\ngo 1.22\n",
      "lib/a.go": "package lib\n\nfunc A() int { return 1 }\n",
      "lib/b.go": "package lib\n\nfunc B() int { return 2 }\n",
      "app/main.go": 'package main\n\nimport _ "example.com/t10go/lib"\n\nfunc main() {}\n',
    });
    initGitRepo(repoDir);

    const app = createApplication({
      storageMode: "file",
      stateRoot,
      languageAdapters: [createGoLanguageAdapter()],
    });
    try {
      const pkgView = await app.analyzeWorkspace({ targetPath: repoDir, view: "packages" });
      expect(pkgView.ok).toBe(true);
      if (pkgView.ok) {
        expect(pkgView.value.dependencyGraph.packageEdges).toEqual([
          { fromPackage: "app", toPackage: "lib", sourceFiles: ["app/main.go"], edgeCount: 1 },
        ]);
        expect(pkgView.value.dependencyGraph.fileToPackageEdges?.[0]?.detail?.sideEffectOnly).toBe(true);
        expect(pkgView.value.dependencyGraph.fileLevelImpactIncomplete).toBe(true);
        expect(pkgView.value.limitations.join("\n")).toContain("cgoEnabled=true");
      }

      const filesView = await app.analyzeWorkspace({ targetPath: repoDir, view: "files" });
      expect(filesView.ok).toBe(false);
      if (!filesView.ok) {
        expect(filesView.error.code).toBe("GRAPH_VIEW_UNAVAILABLE");
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("captures Python relative depth, absolute imports, and dynamic attributes in facts view", async () => {
    const outer = makeTempDir("fasc-t10-py-");
    const repoDir = path.join(outer, "repo");
    writeFiles(repoDir, {
      "pyproject.toml": '[project]\nname = "t10py"\nversion = "0.1.0"\n',
      "pkg/__init__.py": "",
      "pkg/util.py": "def helper():\n    return 1\n",
      "pkg/sub/__init__.py": "",
      "pkg/sub/sibling.py": "def sib():\n    return 2\n",
      "pkg/sub/entry.py": [
        "import pkg.util",
        "from . import sibling",
        "from ..util import helper",
        "def run(name):",
        "    return getattr(pkg.util, name)() + sibling.sib() + helper()",
        "",
      ].join("\n"),
    });
    initGitRepo(repoDir);

    const app = createApplication({
      storageMode: "memory",
      languageAdapters: [createPythonLanguageAdapter()],
    });
    try {
      const factsView = await app.analyzeWorkspace({ targetPath: repoDir, view: "facts" });
      expect(factsView.ok).toBe(true);
      if (!factsView.ok) return;
      const fromEntry = factsView.value.dependencyGraph.edges.filter(
        (e) => e.from === "pkg/sub/entry.py",
      );
      const absEdge = fromEntry.find(
        (e) => e.to === "pkg/util.py" && e.detail?.relativeDepth === 0,
      );
      const rel1Edge = fromEntry.find(
        (e) => e.to === "pkg/sub/sibling.py" && e.detail?.relativeDepth === 1,
      );
      const rel2Edge = fromEntry.find(
        (e) => e.to === "pkg/util.py" && e.detail?.relativeDepth === 2,
      );
      expect(absEdge).toBeDefined();
      expect(rel1Edge).toBeDefined();
      expect(rel2Edge).toBeDefined();
      expect(
        factsView.value.unknowns.items.some((u) => u.category === "metaprogramming"),
      ).toBe(true);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("truncates unknowns for CLI display without ever weakening deletion blocking approval", async () => {
    const outer = makeTempDir("fasc-t10-trunc-");
    const repoDir = path.join(outer, "repo");
    const stateRoot = path.join(outer, "state");
    const deadContent = "export function legacy(): unknown { return eval('1+1'); }\n";
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "t10-trunc", type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "src/index.ts": "export const ok: any = 1;\nexport const ok2: any = 2;\n",
      "src/dead/legacy.ts": deadContent,
    });
    initGitRepo(repoDir);

    const app = createApplication({
      storageMode: "file",
      stateRoot,
      sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      lockCoordinationRoot: path.join(outer, "coord"),
      languageAdapters: [createTypeScriptLanguageAdapter()],
    });
    try {
      let stdout = "";
      let stderr = "";
      const exitCode = await runCli(
        [
          "node",
          "fasc",
          "analyze",
          repoDir,
          "--only-blocking",
          "--unknowns-limit",
          "0",
          "--json",
        ],
        app,
        {
          writeStdout: (chunk) => {
            stdout += chunk;
          },
          writeStderr: (chunk) => {
            stderr += chunk;
          },
        },
      );
      expect(exitCode, stderr).toBe(0);
      const parsed = JSON.parse(stdout) as {
        unknowns: {
          items: unknown[];
          summary: {
            totalCount: number;
            matchedCount: number;
            returnedCount: number;
            truncatedCount: number;
            byDirectory: Record<string, number>;
          };
        };
      };
      expect(parsed.unknowns.items).toHaveLength(0);
      expect(parsed.unknowns.summary.totalCount).toBeGreaterThanOrEqual(3);
      expect(parsed.unknowns.summary.matchedCount).toBe(1);
      expect(parsed.unknowns.summary.returnedCount).toBe(0);
      expect(parsed.unknowns.summary.truncatedCount).toBe(1);
      expect(parsed.unknowns.summary.byDirectory["src/dead"]).toBe(1);

      // Even after truncated analyze populates the cache, deleting dead/legacy.ts MUST still block!
      const delOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "delete",
              path: toWp("src/dead/legacy.ts"),
              expectedBeforeFingerprint: computeContentFingerprint(deadContent),
            },
          ],
          policy: { allowDeleteFiles: true },
        },
      });
      expect(delOutcome.status).toBe("blocked");
      if (delOutcome.status === "blocked") {
        expect(delOutcome.reason.code).toBe("HUMAN_APPROVAL_REQUIRED");
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);
});
