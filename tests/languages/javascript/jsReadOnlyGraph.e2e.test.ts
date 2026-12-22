import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import {
  JAVASCRIPT_CAPABILITY_MATRIX,
  createJavaScriptLanguageAdapter,
} from "../../../src/languages/typescript/public.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function computeNormalizedContentHash(content: string): string {
  return crypto.createHash("sha256").update(content.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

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

function toWp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

async function runCliJson<T>(
  app: ReturnType<typeof createApplication>,
  args: readonly string[],
): Promise<{ readonly exitCode: number; readonly json: T; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(["node", "fasc", ...args], app, {
    writeStdout: (c) => {
      stdout += c;
    },
    writeStderr: (c) => {
      stderr += c;
    },
  });
  return { exitCode, json: JSON.parse(stdout) as T, stderr };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M32 Task 11: restricted JavaScript read-only graph capability (D-12 / 32.3)", () => {
  it("verifies all 4 non-empty D-12 JS benchmarks (js-chain-2/3, js-default-export, js-cycle-2) with tsconfig lacking allowJs", async () => {
    const tsconfigNoAllowJs = JSON.stringify({
      compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", noEmit: true },
      include: ["**/*.ts", "**/*.js"],
    });
    const pkgEsm = JSON.stringify({ name: "bench-js", type: "module" });

    const cases: readonly {
      readonly name: string;
      readonly files: Readonly<Record<string, string>>;
      readonly expectedEdges: readonly string[];
      readonly expectedCycles: number;
    }[] = [
      {
        name: "js-chain-2",
        files: {
          "package.json": pkgEsm,
          "tsconfig.json": tsconfigNoAllowJs,
          "src/b.js": "export const b = 2;\n",
          "src/a.js": "import { b } from './b.js';\nexport const a = b + 1;\n",
        },
        expectedEdges: ["src/a.js -> src/b.js"],
        expectedCycles: 0,
      },
      {
        name: "js-chain-3",
        files: {
          "package.json": pkgEsm,
          "tsconfig.json": tsconfigNoAllowJs,
          "src/c.js": "export const c = 3;\n",
          "src/b.js": "import { c } from './c.js';\nexport const b = c + 1;\n",
          "src/a.js": "import { b } from './b.js';\nexport const a = b + 1;\n",
        },
        expectedEdges: ["src/a.js -> src/b.js", "src/b.js -> src/c.js"],
        expectedCycles: 0,
      },
      {
        name: "js-default-export",
        files: {
          "package.json": pkgEsm,
          "tsconfig.json": tsconfigNoAllowJs,
          "src/greeter.js": "export default function greet(x) { return 'hi ' + x; }\n",
          "src/index.js": "import greet from './greeter.js';\nexport const msg = greet('world');\n",
        },
        expectedEdges: ["src/index.js -> src/greeter.js"],
        expectedCycles: 0,
      },
      {
        name: "js-cycle-2",
        files: {
          "package.json": pkgEsm,
          "tsconfig.json": tsconfigNoAllowJs,
          "src/a.js": "import { b } from './b.js';\nexport const a = () => b();\n",
          "src/b.js": "import { a } from './a.js';\nexport const b = () => a();\n",
        },
        expectedEdges: ["src/a.js -> src/b.js", "src/b.js -> src/a.js"],
        expectedCycles: 1,
      },
    ];

    for (const bench of cases) {
      const repoDir = makeTempDir(`fasc-t11-${bench.name}-`);
      writeFiles(repoDir, bench.files);
      const app = createApplication({ storageMode: "memory" });
      try {
        const res = await app.analyzeWorkspace({ targetPath: repoDir });
        expect(res.ok, bench.name).toBe(true);
        if (!res.ok) continue;
        const edgePairs = res.value.dependencyGraph.edges.map((e) => `${e.from} -> ${e.to}`);
        expect(edgePairs, bench.name).toEqual(bench.expectedEdges);
        expect(res.value.dependencyGraph.cycles, bench.name).toHaveLength(bench.expectedCycles);
      } finally {
        await app.dispose();
      }
    }
  }, 60_000);

  it("handles pure JS without tsconfig, module modes, CJS default extensions, shadowed require, dynamic unknowns, and valid empty graph via CLI & MCP", async () => {
    const outer = makeTempDir("fasc-t11-pure-js-");
    const repoDir = path.join(outer, "cjs-repo");
    const emptyRepoDir = path.join(outer, "empty-graph-repo");
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "cjs-pure", type: "commonjs" }),
      "src/init.js": "globalThis.__init = true;\n",
      "src/util.cjs": "module.exports = { add: (x, y) => x + y };\n",
      "src/sub/index.js": "module.exports = { ok: true };\n",
      "src/dyn.mjs": "import './side.mjs';\nexport const loaded = 1;\n",
      "src/side.mjs": "export const s = 1;\n",
      "src/esmMissingExt.mjs": "import { x } from './side';\nexport const y = x;\n",
      "src/app.js": [
        "require('./init');",
        "const util = require('./util');",
        "const sub = require('./sub');",
        "const fs = require('node:fs');",
        "function shadowedParam(require) { return require('./not-a-real-file'); }",
        "function shadowedLocal() { const require = () => 1; return require(globalThis.dynName); }",
        "async function run(name) {",
        "  const dynLit = await import('./dyn.mjs');",
        "  const dynVar = await import(name);",
        "  const missing = require('./missing-target');",
        "  const reqVar = require(name);",
        "  return util.add(1, 2) + (sub.ok ? 1 : 0) + dynLit.loaded + (fs ? 1 : 0) + Boolean(dynVar) + Boolean(missing) + Boolean(reqVar);",
        "}",
        "module.exports = { run, shadowedParam, shadowedLocal };",
        "",
      ].join("\n"),
    });
    writeFiles(emptyRepoDir, {
      "a.js": "export const a = 1;\n",
      "b.js": "export const b = 2;\n",
    });

    const app = createApplication({ storageMode: "memory" });
    try {
      const cliAnalyze = await runCliJson<{
        readonly dependencyGraph: {
          readonly edges: readonly { readonly from: string; readonly to: string; readonly detail?: { readonly form?: string; readonly sideEffectOnly?: boolean } }[];
          readonly summary: { readonly fileCount: number; readonly edgeCount: number };
        };
        readonly unknowns: { readonly items: readonly { readonly rawCategory: string; readonly file: string }[] };
      }>(app, ["analyze", repoDir, "--view", "facts", "--json"]);
      expect(cliAnalyze.exitCode, cliAnalyze.stderr).toBe(0);

      const edges = cliAnalyze.json.dependencyGraph.edges;
      expect(edges.map((e) => `${e.from} -> ${e.to} [${e.detail?.form}]`)).toEqual([
        "src/app.js -> src/dyn.mjs [dynamic]",
        "src/app.js -> src/init.js [require]",
        "src/app.js -> src/sub/index.js [require]",
        "src/app.js -> src/util.cjs [require]",
        "src/dyn.mjs -> src/side.mjs [static]",
      ]);
      expect(edges.find((e) => e.to === "src/init.js")?.detail?.sideEffectOnly).toBe(true);
      expect(edges.some((e) => e.to.includes("not-a-real-file"))).toBe(false);

      const unknownKeys = cliAnalyze.json.unknowns.items.map((u) => `${u.file}:${u.rawCategory}`);
      expect(unknownKeys).toContain("src/app.js:dynamic_import");
      expect(unknownKeys).toContain("src/app.js:dynamic_require");
      expect(unknownKeys).toContain("src/app.js:js_unresolved_require");
      expect(unknownKeys).toContain("src/esmMissingExt.mjs:js_unresolved_static");
      // Shadowed require(globalThis.dynName) must NOT trigger a second dynamic_require!
      expect(unknownKeys.filter((k) => k === "src/app.js:dynamic_require")).toHaveLength(1);

      // Valid zero-dependency empty graph (2 files, 0 edges, 0 cycles)
      const emptyRes = await app.analyzeWorkspace({ targetPath: emptyRepoDir });
      expect(emptyRes.ok).toBe(true);
      if (emptyRes.ok) {
        expect(emptyRes.value.dependencyGraph.summary.fileCount).toBe(2);
        expect(emptyRes.value.dependencyGraph.summary.edgeCount).toBe(0);
        expect(emptyRes.value.dependencyGraph.summary.cycleCount).toBe(0);
      }

      // Real MCP verification (InMemoryTransport) — still 16 tools, honest readonly_graph supportLevel
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const mcp = createMcpServerInstance(app);
      const client = new Client({ name: "t11-client", version: "1.0.0" });
      await mcp.server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const tools = await client.listTools();
        expect(tools.tools).toHaveLength(16);

        const discovered = await client.callTool({
          name: "discover_workspace",
          arguments: { workspacePath: repoDir },
        });
        expect(discovered.isError).not.toBe(true);
        const discText = (discovered.content as { type: string; text: string }[])[0]?.text ?? "{}";
        const discJson = JSON.parse(discText) as {
          readonly stackInventory: { readonly languages: readonly { readonly language: string; readonly supportLevel: string }[] };
          readonly capabilities: readonly { readonly languageId: string; readonly capabilities: Record<string, { readonly status: string }> }[];
        };
        const jsLang = discJson.stackInventory.languages.find((l) => l.language === "javascript");
        expect(jsLang?.supportLevel).toBe("readonly_graph");
        const jsCap = discJson.capabilities.find((c) => c.languageId === "javascript");
        expect(jsCap?.capabilities["dependency_graph"]?.status).toBe("partial");
        expect(jsCap?.capabilities["verified_patch"]?.status).toBe("unsupported");
        expect(jsCap?.capabilities["gate_typecheck"]?.status).toBe("unsupported");

        const depSummary = await client.callTool({
          name: "get_dependency_summary",
          arguments: { workspacePath: repoDir, view: "facts" },
        });
        expect(depSummary.isError).not.toBe(true);
        const depText = (depSummary.content as { type: string; text: string }[])[0]?.text ?? "{}";
        const depJson = JSON.parse(depText) as {
          readonly summary: { readonly edgeCount: number };
        };
        expect(depJson.summary.edgeCount).toBe(5);
      } finally {
        await client.close();
        await mcp.shutdown();
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("deduplicates mixed TS/JS canonical file identity (allowJs: true) and rejects all unsupported JS operations with CAPABILITY_UNSUPPORTED", async () => {
    const outer = makeTempDir("fasc-t11-mixed-");
    const mixedDir = path.join(outer, "mixed-allowjs");
    const pureJsDir = path.join(outer, "pure-js-git");
    writeFiles(mixedDir, {
      "package.json": JSON.stringify({ name: "mixed-allowjs", type: "module" }),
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
      "src/entry.js": "import { h } from './helper.js';\nexport const e = h + 1;\n",
      "src/app.ts": "import { e } from './entry.js';\nexport const total: number = e;\n",
    });

    const jsContent = "export const value = 1;\n";
    writeFiles(pureJsDir, {
      "package.json": JSON.stringify({ name: "pure-js-git", type: "module" }),
      "src/a.js": jsContent,
    });
    initGitRepo(pureJsDir);

    const app = createApplication({
      storageMode: "memory",
      sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
      lockCoordinationRoot: path.join(outer, "coord"),
    });
    try {
      // Mixed TS/JS with allowJs: true must NOT double-count src/entry.js or src/helper.js
      const mixedRes = await app.analyzeWorkspace({ targetPath: mixedDir });
      expect(mixedRes.ok).toBe(true);
      if (mixedRes.ok) {
        expect(mixedRes.value.dependencyGraph.files.map((f) => f.path)).toEqual([
          "src/app.ts",
          "src/entry.js",
          "src/helper.js",
        ]);
        expect(mixedRes.value.dependencyGraph.summary.fileCount).toBe(3);
        expect(mixedRes.value.dependencyGraph.edges.map((e) => `${e.from} -> ${e.to}`)).toEqual([
          "src/app.ts -> src/entry.js",
          "src/entry.js -> src/helper.js",
        ]);
      }

      // Capability matrix honesty check: ONLY dependency_graph is usable; all other 11 are unsupported
      const usableCaps = Object.values(JAVASCRIPT_CAPABILITY_MATRIX.capabilities)
        .filter((c) => c.status !== "unsupported")
        .map((c) => c.id);
      expect(usableCaps).toEqual(["dependency_graph"]);

      // Explicit CAPABILITY_UNSUPPORTED rejections on pure JS repo
      const patchRes = await app.executeSafeRefactorStep({
        targetPath: pureJsDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: toWp("src/a.js"),
              expectedBeforeFingerprint: computeNormalizedContentHash(jsContent),
              content: "export const value = 2;\n",
            },
          ],
        },
      });
      expect(patchRes.status).toBe("blocked");
      if (patchRes.status === "blocked") {
        expect(patchRes.reason.code).toBe("CAPABILITY_UNSUPPORTED");
      }

      const moveRes = await app.executeSafeRefactorStep({
        targetPath: pureJsDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1:src/a.js:variable:value",
          targetFile: toWp("src/b.js"),
        },
      });
      expect(moveRes.status).toBe("blocked");
      if (moveRes.status === "blocked") {
        expect(moveRes.reason.code).toBe("CAPABILITY_UNSUPPORTED");
      }

      const verifyRes = await app.verifyWorkspace({ targetPath: pureJsDir });
      expect(verifyRes.ok).toBe(false);
      if (!verifyRes.ok) expect(verifyRes.error.code).toBe("CAPABILITY_UNSUPPORTED");

      const symRes = await app.listSymbols({ targetPath: pureJsDir });
      expect(symRes.ok).toBe(false);
      if (!symRes.ok) expect(symRes.error.code).toBe("CAPABILITY_UNSUPPORTED");

      const sliceRes = await app.getRefactorSlice({
        targetPath: pureJsDir,
        file: toWp("src/a.js"),
      });
      expect(sliceRes.ok).toBe(false);
      if (!sliceRes.ok) expect(sliceRes.error.code).toBe("CAPABILITY_UNSUPPORTED");

      // Direct JS adapter port fail-closed check
      const jsAdapter = createJavaScriptLanguageAdapter();
      const syntaxRes = await jsAdapter.syntaxAndPatch.verifyWrittenSyntax([
        { file: toWp("src/a.js"), content: jsContent },
      ]);
      expect(syntaxRes.ok).toBe(false);
      if (!syntaxRes.ok) {
        expect(syntaxRes.diagnostics[0]?.message).toContain("CAPABILITY_UNSUPPORTED");
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);
});
