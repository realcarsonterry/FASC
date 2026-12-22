import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import { ok } from "../../src/shared/result.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import { runAnalyzeWorkspace } from "../../src/workflows/analyze-workspace/index.js";
import type { AnalyzeWorkspacePorts } from "../../src/workflows/analyze-workspace/index.js";
import {
  buildTestTsProjectUnit,
  openTsAnalysisSession as openAnalysisSession,
} from "../helpers/openTsAnalysis.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const MESSY_MONOLITH_DIR = path.join(REPO_ROOT, "fixtures", "messy-monolith");

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function snapshotDirectoryHashes(rootDir: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join("/");
        const digest = crypto.createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex");
        result[rel] = digest;
      }
    }
  };
  walk(rootDir);
  return result;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("analyzeWorkspace integration", () => {
  it("analyzes fixtures/messy-monolith accurately without modifying any target files", async () => {
    const beforeSnapshot = snapshotDirectoryHashes(MESSY_MONOLITH_DIR);
    const app = createApplication();

    const first = await app.analyzeWorkspace({ targetPath: MESSY_MONOLITH_DIR });
    const second = await app.analyzeWorkspace({ targetPath: MESSY_MONOLITH_DIR });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) {
      return;
    }

    const report = first.value;
    expect(report.schemaVersion).toBe("1.0");
    expect(report.workspace.name).toBe("messy-monolith");
    expect(report.workspace.tsconfigPath).toBe("tsconfig.json");

    expect(report.dependencyGraph.cycles).toEqual([
      {
        id: "cycle:src/billingFlow.ts#2",
        files: ["src/billingFlow.ts", "src/orderFlow.ts"],
        isSelfLoop: false,
        edgeCount: 2,
        runtimeEdgeCount: 2,
        typeOnlyEdgeCount: 0,
      },
    ]);

    // Default file-level projection deduplicates mixed value+type endpoints (D-14 / M32),
    // while explicit `facts` and `files` views expose both raw edges and edgeKinds.
    const godToLegacyEdges = report.dependencyGraph.edges.filter(
      (edge) => edge.from === "src/godService.ts" && edge.to === "src/legacyTypes.ts",
    );
    expect(godToLegacyEdges.map((edge) => edge.kind)).toEqual(["runtime"]);

    const factsReport = await app.analyzeWorkspace({ targetPath: MESSY_MONOLITH_DIR, view: "facts" });
    expect(factsReport.ok).toBe(true);
    if (factsReport.ok) {
      const godToLegacyFacts = factsReport.value.dependencyGraph.edges.filter(
        (edge) => edge.from === "src/godService.ts" && edge.to === "src/legacyTypes.ts",
      );
      expect(godToLegacyFacts.map((edge) => edge.kind)).toEqual(["runtime", "type-only"]);
    }
    const filesReport = await app.analyzeWorkspace({ targetPath: MESSY_MONOLITH_DIR, view: "files" });
    expect(filesReport.ok).toBe(true);
    if (filesReport.ok) {
      const godToLegacyFile = filesReport.value.dependencyGraph.edges.filter(
        (edge) => edge.from === "src/godService.ts" && edge.to === "src/legacyTypes.ts",
      );
      expect(godToLegacyFile).toHaveLength(1);
      expect(godToLegacyFile[0]?.edgeKinds).toEqual(["runtime", "type-only"]);
    }

    const dynamicImportFindings = report.unknowns.items.filter(
      (item) => item.category === "dynamic_import" && item.file === "src/dynamicLoader.ts",
    );
    expect(dynamicImportFindings).toHaveLength(1);
    expect(dynamicImportFindings[0]?.severity).toBe("blocking");

    const explicitAnyFindings = report.unknowns.items.filter(
      (item) => item.category === "explicit_any" && item.file === "src/legacyTypes.ts",
    );
    expect(explicitAnyFindings.length).toBeGreaterThanOrEqual(4);
    expect(explicitAnyFindings.every((item) => item.severity === "warning")).toBe(true);

    expect(first.value).toEqual(second.value);

    const afterSnapshot = snapshotDirectoryHashes(MESSY_MONOLITH_DIR);
    expect(afterSnapshot).toEqual(beforeSnapshot);
  });

  it("detects eval, new Function, unresolved imports, and degrades revision outside git", async () => {
    const tempWorkspace = createTempDir("refact-unknowns-");
    fs.mkdirSync(path.join(tempWorkspace, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tempWorkspace, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(tempWorkspace, "src", "risky.ts"),
      [
        'import { missingSymbol } from "./doesNotExist.js";',
        "export function runDynamic(code: string): unknown {",
        "  const fn = new Function('return 1');",
        "  const evaluated = eval(code);",
        "  return [missingSymbol, fn(), evaluated];",
        "}",
      ].join("\n"),
      "utf8",
    );

    const app = createApplication();
    const result = await app.analyzeWorkspace({ targetPath: tempWorkspace });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.value.workspace.revision.kind).toBe("content-hash");
    if (result.value.workspace.revision.kind === "content-hash") {
      expect(result.value.workspace.revision.degradedReason).toBe("not_a_git_repository");
    }
    expect(result.value.health.status).toBe("degraded");

    const categories = new Set(result.value.unknowns.items.map((item) => item.category));
    expect(categories.has("unresolved_import")).toBe(true);
    expect(categories.has("new_function")).toBe(true);
    expect(categories.has("eval_call")).toBe(true);
  });

  it("fails closed when no supported project unit or explicit tsconfig.json exists", async () => {
    const tempWorkspace = createTempDir("refact-no-tsconfig-");
    const app = createApplication();

    const doctorResult = await app.doctorWorkspace({ targetPath: tempWorkspace });
    expect(doctorResult.ok).toBe(true);
    if (doctorResult.ok) {
      expect(doctorResult.value.status).toBe("unhealthy");
      expect(doctorResult.value.descriptor.tsconfigPath).toBeNull();
    }

    const analyzeResult = await app.analyzeWorkspace({ targetPath: tempWorkspace });
    expect(analyzeResult.ok).toBe(false);
    if (!analyzeResult.ok) {
      expect(analyzeResult.error.code).toBe("NO_SUPPORTED_PROJECT_UNIT");
    }

    const explicitTsconfigResult = await app.analyzeWorkspace({
      targetPath: tempWorkspace,
      tsconfigPath: "tsconfig.json",
    });
    expect(explicitTsconfigResult.ok).toBe(false);
    if (!explicitTsconfigResult.ok) {
      expect(explicitTsconfigResult.error.code).toBe("TSCONFIG_NOT_FOUND");
    }
  });

  it("disposes analysis sessions idempotently and never masks primary errors", async () => {
    const opened = await openAnalysisSession({ targetPath: MESSY_MONOLITH_DIR });
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      await opened.value.dispose();
      await expect(opened.value.dispose()).resolves.toBeUndefined();
      await expect(opened.value.analyzeDependencyGraph()).rejects.toThrow(/disposed/i);
    }

    const tsconfig = createWorkspacePath("tsconfig.json");
    expect(tsconfig.ok).toBe(true);
    if (!tsconfig.ok) {
      return;
    }

    const disposeSpy = vi.fn(async () => {
      throw new Error("dispose-secondary-failure");
    });

    const failingPorts: AnalyzeWorkspacePorts = {
      inspectWorkspace: async () =>
        ok({
          descriptor: {
            workspaceId: "ws_0000000000000000",
            name: "mock",
            projects: [buildTestTsProjectUnit(tsconfig.value)],
            unmanagedPaths: [],
            tsconfigPath: tsconfig.value,
            revision: {
              kind: "content-hash",
              value: "sha256:0000",
              degradedReason: "not_a_git_repository",
            },
            submodulePaths: [],
          },
          status: "degraded",
          checks: [],
        }),
      openAnalysisSession: async () =>
        ok({
          analyzeDependencyGraph: async () => {
            throw new Error("primary-analysis-failure");
          },
          scanUnknowns: async () => {
            throw new Error("should-not-run");
          },
          dispose: disposeSpy,
        }),
    };

    await expect(
      runAnalyzeWorkspace(failingPorts, { targetPath: MESSY_MONOLITH_DIR }),
    ).rejects.toThrow("primary-analysis-failure");
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });
});
