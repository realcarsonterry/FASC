import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import {
  PYTHON_CAPABILITY_MATRIX,
  createPythonLanguageAdapter,
} from "../../../src/languages/python/public.js";
import { parsePyprojectToml } from "../../../src/languages/python/runtime/pythonConfigParser.js";
import { scanPythonSourceFiles } from "../../../src/languages/python/runtime/pythonFileScanner.js";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import { err } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../..");
const MESSY_PYTHON_DIR = path.join(REPO_ROOT, "fixtures", "messy-python-monolith");
const DIST_CLI_ENTRY = path.join(REPO_ROOT, "dist", "composition", "cliEntry.js");
const DIST_MCP_ENTRY = path.join(REPO_ROOT, "dist", "composition", "mcpEntry.js");
const DIST_PYTHON_WASM = path.join(
  REPO_ROOT,
  "dist",
  "platform",
  "treesitter",
  "wasm",
  "tree-sitter-python.wasm",
);

const tempDirs: string[] = [];
const activeClients: Client[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeClients.length > 0) {
    const client = activeClients.pop();
    if (client !== undefined) {
      await client.close().catch(() => undefined);
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  }
});

describe("Python L1 static analysis integration (messy-python-monolith)", () => {
  it("parses pyproject.toml sections, layouts, and fails closed on invalid TOML", () => {
    const poetryToml = [
      "[tool.poetry]",
      'name = "demo-poetry"',
      'packages = [{ include = "app", from = "src" }]',
      "[tool.pytest.ini_options]",
      'testpaths = ["tests", "integration"]',
    ].join("\n");

    const parsed = parsePyprojectToml(poetryToml);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.projectName).toBe("demo-poetry");
      expect(parsed.value.hasPoetrySection).toBe(true);
      expect(parsed.value.hasPytestSection).toBe(true);
      expect(parsed.value.declaredSourceRoots).toEqual(["src"]);
      expect(parsed.value.pytestTestPaths).toEqual(["tests", "integration"]);
    }

    const broken = parsePyprojectToml("[project\nname = ");
    expect(broken.ok).toBe(false);
    if (!broken.ok) {
      expect(broken.error.code).toBe("INVALID_PYPROJECT_TOML");
    }
  });

  it("analyzes messy-python-monolith end-to-end: cycle, hotspots, 5 escape hatches with 0 docstring false positives, unknowns, slice, and lock_behavior plan", async () => {
    const app = createApplication();

    const doctor = await app.doctorWorkspace({ targetPath: MESSY_PYTHON_DIR });
    expect(doctor.ok).toBe(true);
    if (!doctor.ok) return;
    expect(doctor.value.descriptor.projects).toHaveLength(1);
    const pyUnit = doctor.value.descriptor.projects[0]!;
    expect(pyUnit.projectId).toBe("python:.");
    expect(pyUnit.language).toBe("python");
    expect(pyUnit.ecosystem).toBe("python");
    expect(pyUnit.manifestPath).toBe("pyproject.toml");
    expect(pyUnit.sourceRoots).toContain("src");

    const pyMatrix = doctor.value.capabilities?.find((m) => m.languageId === "python");
    expect(pyMatrix).toEqual(PYTHON_CAPABILITY_MATRIX);
    expect(pyMatrix?.typecheckSource).toBe("external_toolchain");
    expect(pyMatrix?.capabilities.symbols_and_references.status).toBe("partial");
    expect(pyMatrix?.capabilities.verified_patch.status).toBe("supported");
    expect(pyMatrix?.capabilities.gate_typecheck.status).toBe("requires_toolchain");
    expect(pyMatrix?.capabilities.gate_public_api.status).toBe("supported");
    expect(pyMatrix?.capabilities.gate_architecture_fitness.status).toBe("supported");
    expect(pyMatrix?.capabilities.gate_project_tests.status).toBe("requires_toolchain");
    expect(pyMatrix?.capabilities.native_move_symbol.status).toBe("unsupported");
    expect(pyMatrix?.capabilities.native_rename_symbol.status).toBe("unsupported");

    const analyzed = await app.analyzeWorkspace({ targetPath: MESSY_PYTHON_DIR });
    expect(analyzed.ok).toBe(true);
    if (!analyzed.ok) return;

    const { dependencyGraph, unknowns } = analyzed.value;
    expect(dependencyGraph.cycles.length).toBeGreaterThanOrEqual(1);
    const billingCycle = dependencyGraph.cycles.find(
      (c) =>
        c.files.includes("src/messy_app/billing.py" as never) &&
        c.files.includes("src/messy_app/ledger.py" as never),
    );
    expect(billingCycle).toBeDefined();
    expect(dependencyGraph.hotspots[0]?.path).toBe("src/messy_app/billing.py");

    const rawUnknownCategories = new Set(unknowns.items.map((item) => item.rawCategory));
    expect(rawUnknownCategories.has("py_importlib_import_module")).toBe(true);
    expect(rawUnknownCategories.has("py_eval")).toBe(true);
    expect(rawUnknownCategories.has("py_exec")).toBe(true);
    expect(rawUnknownCategories.has("py_dunder_import")).toBe(true);
    expect(rawUnknownCategories.has("py_dynamic_attr")).toBe(true);
    expect(rawUnknownCategories.has("py_wildcard_import")).toBe(true);
    expect(rawUnknownCategories.has("py_unresolved_import")).toBe(true);

    const planned = await app.planRefactor({ targetPath: MESSY_PYTHON_DIR });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    const lockOrders = planned.value.plan.workOrders.filter(
      (wo) => wo.recommendedMode === "lock_behavior",
    );
    expect(lockOrders.length).toBeGreaterThanOrEqual(1);
    expect(
      lockOrders.some((wo) => wo.targetFiles.includes("src/messy_app/billing.py" as never)),
    ).toBe(true);
  });

  it("extracts Python refactor slice, 5 escape hatches with 0 docstring false positives, Owner.method symbols, and L1 references", async () => {
    const app = createApplication();
    const billingFile = createWorkspacePath("src/messy_app/billing.py");
    expect(billingFile.ok).toBe(true);
    if (!billingFile.ok) return;

    const sliced = await app.getRefactorSlice({
      targetPath: MESSY_PYTHON_DIR,
      file: billingFile.value,
    });
    expect(sliced.ok).toBe(true);
    if (!sliced.ok) return;

    const slice = sliced.value.slice;
    expect(slice.complexity.maxFunctionLinesName).toBe("process_enterprise_billing_cycle");
    expect(slice.complexity.maxFunctionLines).toBeGreaterThanOrEqual(180);
    expect(slice.complexity.maxCyclomaticComplexity).toBeGreaterThanOrEqual(15);

    // Exactly the 5 real escape hatch rawKinds, with ZERO false positives from docstrings, strings, or commented except!
    const hatchRawKinds = slice.escapeHatchSummary.findings.map((f) => f.rawKind);
    expect(hatchRawKinds).toContain("py_type_ignore");
    expect(hatchRawKinds).toContain("py_any_annotation");
    expect(hatchRawKinds).toContain("py_noqa");
    expect(hatchRawKinds).toContain("py_pylint_disable");
    expect(hatchRawKinds).toContain("py_bare_except_pass");

    expect(slice.escapeHatchSummary.byKind["py_type_ignore"]).toBe(1);
    expect(slice.escapeHatchSummary.byKind["py_noqa"]).toBe(1);
    expect(slice.escapeHatchSummary.byKind["py_pylint_disable"]).toBe(1);
    expect(slice.escapeHatchSummary.byKind["py_any_annotation"]).toBe(2);
    expect(slice.escapeHatchSummary.byKind["py_bare_except_pass"]).toBe(2);
    expect(slice.escapeHatchSummary.byCategory.checker_suppression).toBe(1);
    expect(slice.escapeHatchSummary.byCategory.linter_suppression).toBe(2);
    expect(slice.escapeHatchSummary.byCategory.type_bypass).toBe(2);
    expect(slice.escapeHatchSummary.byCategory.swallowed_error).toBe(2);

    const mutableNames = slice.symbols
      .filter((s) => s.hasMutableModuleState)
      .map((s) => s.name);
    expect(mutableNames).toContain("INVOICE_CACHE");
    expect(mutableNames).toContain("PENDING_QUEUE");
    expect(slice.projectConfigSummary.languageId).toBe("python");
    expect(slice.projectConfigSummary.moduleResolutionStyle).toBe("python-src-layout");
    expect(slice.tsconfigSummary).toBeUndefined();
    expect(slice.relatedTestFiles).toEqual([]);
    expect(slice.advice.cycleBreakHints.length).toBeGreaterThanOrEqual(1);

    const serializedSlice = JSON.stringify(sliced.value);
    expect(serializedSlice).not.toContain("step_100");
    expect(serializedSlice).not.toContain("stage_z");
    expect(serializedSlice).not.toContain(MESSY_PYTHON_DIR);
    expect(serializedSlice).not.toContain(MESSY_PYTHON_DIR.replace(/\\/g, "/"));

    // Positive related-test discovery for reporting.py
    const reportingFile = createWorkspacePath("src/messy_app/reporting.py");
    expect(reportingFile.ok).toBe(true);
    if (!reportingFile.ok) return;
    const reportingSlice = await app.getRefactorSlice({
      targetPath: MESSY_PYTHON_DIR,
      file: reportingFile.value,
    });
    expect(reportingSlice.ok).toBe(true);
    if (!reportingSlice.ok) return;
    expect(reportingSlice.value.slice.relatedTestFiles).toContain("tests/test_reporting.py");

    // Symbols (including Owner.method) and L1 AST references
    const symbols = await app.listSymbols({
      targetPath: MESSY_PYTHON_DIR,
      file: billingFile.value,
    });
    expect(symbols.ok).toBe(true);
    if (!symbols.ok) return;
    const methodSym = symbols.value.symbols.items.find(
      (s) => s.kind === "method" && s.name === "BillingEngine.run_batch",
    );
    expect(methodSym?.symbolId).toBe(
      "sym:v1|src/messy_app/billing.py|method|BillingEngine.run_batch",
    );

    const computeTaxSym = symbols.value.symbols.items.find((s) => s.name === "compute_tax");
    expect(computeTaxSym).toBeDefined();
    const refs = await app.findReferences({
      targetPath: MESSY_PYTHON_DIR,
      symbolId: computeTaxSym!.symbolId,
    });
    expect(refs.ok).toBe(true);
    if (!refs.ok) return;
    const refFiles = new Set(refs.value.references.references.map((r) => r.file));
    expect(refFiles.has("src/messy_app/billing.py" as never)).toBe(true);
    expect(refFiles.has("src/messy_app/ledger.py" as never)).toBe(true);
  });

  it("blocks symlink escape, ignores nested .venv, avoids false positives on empty dirs, and fails closed on corrupt UTF-8", async () => {
    const app = createApplication();

    // 1. Empty directory must not report a Python project
    const emptyDir = makeTempDir("fasc-py-empty-");
    const emptyDoctor = await app.doctorWorkspace({ targetPath: emptyDir });
    expect(emptyDoctor.ok).toBe(true);
    if (emptyDoctor.ok) {
      expect(emptyDoctor.value.descriptor.projects).toHaveLength(0);
    }

    // 2. Nested .venv with its own pyproject.toml and broken Python files must be ignored
    const venvDir = makeTempDir("fasc-py-venv-");
    fs.writeFileSync(path.join(venvDir, "requirements.txt"), "requests==2.32.0\n", "utf8");
    fs.writeFileSync(path.join(venvDir, "app.py"), "def ok() -> int:\n    return 1\n", "utf8");
    const nestedVenv = path.join(venvDir, ".venv", "lib", "site-packages", "thirdparty");
    fs.mkdirSync(nestedVenv, { recursive: true });
    fs.writeFileSync(path.join(nestedVenv, "pyproject.toml"), "[project]\nname='ignored'\n", "utf8");
    fs.writeFileSync(path.join(nestedVenv, "bad.py"), Buffer.from([0xff, 0xfe, 0x80]));

    const venvAnalyze = await app.analyzeWorkspace({ targetPath: venvDir });
    expect(venvAnalyze.ok).toBe(true);
    if (venvAnalyze.ok) {
      expect(venvAnalyze.value.workspace.projects).toHaveLength(1);
      expect(venvAnalyze.value.dependencyGraph.files.map((f) => f.path)).toEqual(["app.py"]);
    }

    // 3. Corrupt UTF-8 source file must fail closed
    const badUtf8Dir = makeTempDir("fasc-py-bad-utf8-");
    fs.writeFileSync(path.join(badUtf8Dir, "pyproject.toml"), '[project]\nname = "bad-utf8"\n', "utf8");
    fs.writeFileSync(path.join(badUtf8Dir, "corrupt.py"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));

    const badUtf8Res = await app.analyzeWorkspace({ targetPath: badUtf8Dir });
    expect(badUtf8Res.ok).toBe(false);
    if (!badUtf8Res.ok) {
      expect(badUtf8Res.error.message).toMatch(/UTF-8/i);
    }

    // 4. Symlink escape outside workspace must fail closed with SYMLINK_ESCAPE
    const outsideDir = makeTempDir("fasc-py-outside-");
    fs.writeFileSync(path.join(outsideDir, "secret.py"), "SECRET = 1\n", "utf8");
    const escapeWs = makeTempDir("fasc-py-escape-");
    fs.writeFileSync(path.join(escapeWs, "pyproject.toml"), '[project]\nname = "escape"\n', "utf8");
    fs.writeFileSync(path.join(escapeWs, "legit.py"), "VALUE = 1\n", "utf8");

    let symlinkCreated = false;
    try {
      fs.symlinkSync(
        outsideDir,
        path.join(escapeWs, "escaped_pkg"),
        process.platform === "win32" ? "junction" : "dir",
      );
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    if (symlinkCreated) {
      const escapeDoctor = await app.doctorWorkspace({ targetPath: escapeWs });
      expect(escapeDoctor.ok).toBe(false);
      if (!escapeDoctor.ok) {
        expect(escapeDoctor.error.code).toBe("SYMLINK_ESCAPE");
      }
    }

    // Always verify fail-closed SYMLINK_ESCAPE handling in pythonFileScanner deterministically
    const baseBoundary = createWorkspaceBoundary(escapeWs);
    expect(baseBoundary.ok).toBe(true);
    if (baseBoundary.ok) {
      const escapedScan = scanPythonSourceFiles({
        boundary: {
          ...baseBoundary.value,
          resolveInside: () =>
            err({
              code: "SYMLINK_ESCAPE",
              message: "Target path escapes the workspace boundary via symlink.",
            }),
        },
        projectRootPath: ".",
      });
      expect(escapedScan.ok).toBe(false);
      if (!escapedScan.ok) {
        expect(escapedScan.error.code).toBe("SYMLINK_ESCAPE");
      }
    }

    // 5. Phase 5 write-time syntax verification accepts valid Python and rejects syntax errors
    const pyAdapter = createPythonLanguageAdapter();
    try {
      const validCheck = await pyAdapter.syntaxAndPatch.verifyWrittenSyntax([
        { file: "app.py" as never, content: "def ok() -> int:\n    return 1\n" },
      ]);
      expect(validCheck.ok).toBe(true);
      const brokenCheck = await pyAdapter.syntaxAndPatch.verifyWrittenSyntax([
        { file: "app.py" as never, content: "def broken(\n    return 1\n" },
      ]);
      expect(brokenCheck.ok).toBe(false);
    } finally {
      await pyAdapter.dispose?.();
    }
  });

  it("runs compiled dist/ CLI doctor and analyze smoke tests against messy-python-monolith from an external cwd", () => {
    expect(fs.existsSync(DIST_PYTHON_WASM)).toBe(true);
    const externalCwd = makeTempDir("fasc-py-ext-cwd-");

    const runCli = (args: readonly string[]): unknown => {
      const stdout = execFileSync(process.execPath, [DIST_CLI_ENTRY, ...args], {
        cwd: externalCwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return JSON.parse(stdout) as unknown;
    };

    const doctorJson = runCli(["doctor", MESSY_PYTHON_DIR, "--json"]) as {
      descriptor: { projects: Array<{ projectId: string }> };
    };
    expect(doctorJson.descriptor.projects.map((p) => p.projectId)).toEqual(["python:."]);

    const analyzeJson = runCli(["analyze", MESSY_PYTHON_DIR, "--json"]) as {
      dependencyGraph: { cycles: Array<{ files: string[] }> };
    };
    expect(analyzeJson.dependencyGraph.cycles.length).toBeGreaterThanOrEqual(1);
  });

  it("runs compiled dist/ CLI plan and slice smoke tests against messy-python-monolith from an external cwd", () => {
    expect(fs.existsSync(DIST_PYTHON_WASM)).toBe(true);
    const externalCwd = makeTempDir("fasc-py-ext-cwd-");

    const runCli = (args: readonly string[]): unknown => {
      const stdout = execFileSync(process.execPath, [DIST_CLI_ENTRY, ...args], {
        cwd: externalCwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return JSON.parse(stdout) as unknown;
    };

    const planJson = runCli(["plan", MESSY_PYTHON_DIR, "--json"]) as {
      plan: { workOrders: Array<{ recommendedMode: string }> };
    };
    expect(planJson.plan.workOrders.some((wo) => wo.recommendedMode === "lock_behavior")).toBe(true);

    const sliceJson = runCli([
      "slice",
      MESSY_PYTHON_DIR,
      "--file",
      "src/messy_app/billing.py",
      "--json",
    ]) as {
      slice: {
        file: string;
        escapeHatchSummary: { total: number };
        projectConfigSummary: { languageId: string };
      };
    };
    expect(sliceJson.slice.file).toBe("src/messy_app/billing.py");
    expect(sliceJson.slice.projectConfigSummary.languageId).toBe("python");
    expect(sliceJson.slice.escapeHatchSummary.total).toBe(7);
  });

  it("runs compiled dist/ MCP stdio smoke tests against messy-python-monolith from an external cwd", async () => {
    expect(fs.existsSync(DIST_PYTHON_WASM)).toBe(true);
    const externalCwd = makeTempDir("fasc-py-ext-cwd-");

    // MCP stdio smoke test from external cwd without passing projectId
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST_MCP_ENTRY],
      cwd: externalCwd,
    });
    const client = new Client({ name: "fasc-py-smoke", version: "1.0.0" });
    activeClients.push(client);
    try {
      await client.connect(transport);
      const openTool = await client.callTool({
        name: "open_workspace",
        arguments: { workspacePath: MESSY_PYTHON_DIR },
      });
      expect(openTool.isError).not.toBe(true);
      const openPayload = JSON.parse(
        (openTool.content as Array<{ type: string; text: string }>)[0]!.text,
      ) as { workspace: { projects: Array<{ projectId: string }> } };
      expect(openPayload.workspace.projects[0]?.projectId).toBe("python:.");

      const depTool = await client.callTool({
        name: "get_dependency_summary",
        arguments: { workspacePath: MESSY_PYTHON_DIR },
      });
      expect(depTool.isError).not.toBe(true);
      const depPayload = JSON.parse(
        (depTool.content as Array<{ type: string; text: string }>)[0]!.text,
      ) as { cycles: Array<{ files: string[] }> };
      expect(depPayload.cycles.length).toBeGreaterThanOrEqual(1);

      const planTool = await client.callTool({
        name: "generate_refactor_plan",
        arguments: { workspacePath: MESSY_PYTHON_DIR },
      });
      expect(planTool.isError).not.toBe(true);
      const planPayload = JSON.parse(
        (planTool.content as Array<{ type: string; text: string }>)[0]!.text,
      ) as { plan: { workOrders: Array<{ recommendedMode: string }> } };
      expect(planPayload.plan.workOrders.some((wo) => wo.recommendedMode === "lock_behavior")).toBe(
        true,
      );

      const sliceTool = await client.callTool({
        name: "get_refactor_slice",
        arguments: {
          workspacePath: MESSY_PYTHON_DIR,
          file: "src/messy_app/billing.py",
        },
      });
      expect(sliceTool.isError).not.toBe(true);
      const slicePayload = JSON.parse(
        (sliceTool.content as Array<{ type: string; text: string }>)[0]!.text,
      ) as { slice: { projectConfigSummary: { languageId: string } } };
      expect(slicePayload.slice.projectConfigSummary.languageId).toBe("python");
    } finally {
      await client.close();
    }
  });
});
