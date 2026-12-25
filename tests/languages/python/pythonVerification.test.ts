import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import {
  PYTHON_LANGUAGE_ID,
  PYTHON_PUBLIC_API_LIMITATION,
  createPythonLanguageAdapter,
  createPythonPatchSupport,
  createPythonVerificationSupport,
  createPythonWorktreeDependencyProvider,
} from "../../../src/languages/python/public.js";
import type { PythonProcessRunner } from "../../../src/languages/python/public.js";
import { openPythonProjectContext } from "../../../src/languages/python/runtime/pythonProjectContext.js";
import { capturePythonPublicApiSnapshot } from "../../../src/languages/python/verification/pythonPublicApi.js";
import {
  parseMypyTextDiagnostics,
  parsePyrightJsonDiagnostics,
} from "../../../src/languages/python/verification/pythonTypeChecker.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  diffPublicApiSnapshots,
  runProjectTestGate,
} from "../../../src/modules/verification/public.js";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import type { ProcessExecutionOutput } from "../../../src/platform/process/types.js";
import { createTreeSitterRuntime } from "../../../src/platform/treesitter/index.js";
import { createProjectRootPath, formatProjectUnitId } from "../../../src/shared/languageId.js";
import type { ProjectRootPath } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function wp(raw: string): WorkspacePath {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

function pr(raw: string): ProjectRootPath {
  const parsed = createProjectRootPath(raw);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

function makeProjectUnit(rootPath: ProjectRootPath = ".", sourceRoots?: readonly ProjectRootPath[]): ProjectUnitDescriptor {
  const idRes = formatProjectUnitId({ languageId: PYTHON_LANGUAGE_ID, rootPath });
  if (!idRes.ok) throw new Error(idRes.error.message);
  return {
    projectId: idRes.value,
    language: PYTHON_LANGUAGE_ID,
    ecosystem: "python",
    displayName: "Python Test Project",
    rootPath,
    configFiles: [wp(rootPath === "." ? "pyproject.toml" : `${rootPath}/pyproject.toml`)],
    sourceRoots: sourceRoots ?? [rootPath],
    manifestPath: wp(rootPath === "." ? "pyproject.toml" : `${rootPath}/pyproject.toml`),
    graphGranularity: "file",
  };
}

function makeExecOutput(overrides: Partial<ProcessExecutionOutput> = {}): ProcessExecutionOutput {
  return {
    exitCode: 0,
    signal: null,
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    outputTruncated: false,
    timedOut: false,
    aborted: false,
    terminationReason: "completed",
    durationMs: 5,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Python P5 patchSupport, Public API, L2 typecheck, test runner, and PYTHONPATH merge", () => {
  it("detects indentation, missing-colon, and unclosed-paren syntax errors with accurate line:column and classifies test paths relative to projectRoot", async () => {
    const runtime = createTreeSitterRuntime();
    const patchSupport = createPythonPatchSupport(runtime);

    expect(patchSupport.isManagedSourceFile(wp("src/app.py"))).toBe(true);
    expect(patchSupport.isManagedSourceFile(wp("README.md"))).toBe(false);

    // Relative to '.'
    expect(patchSupport.isTestFilePath(wp("tests/helpers.py"), ".")).toBe(true);
    expect(patchSupport.isTestFilePath(wp("src/test_billing.py"), ".")).toBe(true);
    expect(patchSupport.isTestFilePath(wp("src/billing_test.py"), ".")).toBe(true);
    expect(patchSupport.isTestFilePath(wp("conftest.py"), ".")).toBe(true);
    expect(patchSupport.isTestFilePath(wp("src/conftest.py"), ".")).toBe(true);
    expect(patchSupport.isTestFilePath(wp("src/billing.py"), ".")).toBe(false);
    expect(patchSupport.isTestFilePath(wp("tests/notes.md"), ".")).toBe(false);

    // Relative to nested subproject root
    const subRoot = pr("services/api");
    expect(patchSupport.isTestFilePath(wp("services/api/tests/test_a.py"), subRoot)).toBe(true);
    expect(patchSupport.isTestFilePath(wp("services/api/conftest.py"), subRoot)).toBe(true);
    expect(patchSupport.isTestFilePath(wp("other/tests/test_a.py"), subRoot)).toBe(false);

    const validRes = await patchSupport.verifyWrittenSyntax([
      { file: wp("src/good.py"), content: "def add(a: int, b: int) -> int:\n    return a + b\n" },
      { file: wp("README.md"), content: "not python {{{{" },
    ]);
    expect(validRes.ok).toBe(true);

    const missingColon = await patchSupport.verifyWrittenSyntax([
      { file: wp("src/colon.py"), content: "def add(a: int, b: int) -> int\n    return a + b\n" },
    ]);
    expect(missingColon.ok).toBe(false);
    if (!missingColon.ok) {
      expect(missingColon.diagnostics[0]?.file).toBe("src/colon.py");
      expect(missingColon.diagnostics[0]?.line).toBe(1);
    }

    const unclosedParen = await patchSupport.verifyWrittenSyntax([
      { file: wp("src/paren.py"), content: "x = (1 + 2\ny = 3\n" },
    ]);
    expect(unclosedParen.ok).toBe(false);
    if (!unclosedParen.ok) {
      expect(unclosedParen.diagnostics[0]?.file).toBe("src/paren.py");
      expect(unclosedParen.diagnostics[0]?.line).toBeGreaterThanOrEqual(1);
    }

    const badIndent = await patchSupport.verifyWrittenSyntax([
      { file: wp("src/indent.py"), content: "def f():\n    x = 1\n  y = 2\n" },
    ]);
    expect(badIndent.ok).toBe(false);
    if (!badIndent.ok) {
      expect(badIndent.diagnostics[0]?.file).toBe("src/indent.py");
      expect(badIndent.diagnostics[0]?.line).toBeGreaterThanOrEqual(2);
    }
  });

  it("captures format-agnostic AST Public API snapshots: immune to whitespace/comments/reformatting, detects removed exports and parameter renames", async () => {
    const runtime = createTreeSitterRuntime();
    const dirA = makeTempDir("fasc-py-api-a-");
    const dirB = makeTempDir("fasc-py-api-b-");
    const dirC = makeTempDir("fasc-py-api-c-");

    const writePkg = (root: string, billingSrc: string, includeAll = true): void => {
      fs.writeFileSync(path.join(root, "pyproject.toml"), '[project]\nname = "demo"\n', "utf8");
      fs.mkdirSync(path.join(root, "src", "demo"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "src", "demo", "__init__.py"),
        [
          "from .billing import BillingService, compute_tax, DEFAULT_RATE",
          includeAll ? '__all__ = ["BillingService", "compute_tax", "DEFAULT_RATE"]' : "",
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(path.join(root, "src", "demo", "billing.py"), billingSrc, "utf8");
    };

    const compactBilling = [
      "DEFAULT_RATE: float = 0.1",
      "",
      "def compute_tax(amount: float, rate: float = 0.1, *extra: int, strict: bool = True, **opts: str) -> float:",
      "    return amount * rate",
      "",
      "async def fetch_rate(code: str) -> float:",
      "    return 0.1",
      "",
      "class BillingService(object):",
      "    def __init__(self, currency: str = 'USD') -> None:",
      "        self.currency = currency",
      "    def charge(self, cents: int) -> int:",
      "        return cents",
      "    def _private_helper(self) -> None:",
      "        pass",
      "",
    ].join("\n");

    const reformattedBilling = [
      "# Top comment added",
      "",
      "DEFAULT_RATE: float = (0.1)",
      "",
      "",
      "def compute_tax(",
      "    amount: float,  # gross amount",
      "    rate: float = 0.1,",
      "    *extra: int,",
      "    strict: bool = True,",
      "    **opts: str,",
      ") -> float:",
      "    # reordered comments and blank lines",
      "    return amount * rate",
      "",
      "class BillingService(",
      "    object,",
      "):",
      "    def _private_helper(self, extra: int = 1) -> None:",
      "        pass",
      "",
      "    def charge(",
      "        self,",
      "        cents: int,",
      "    ) -> int:",
      "        return cents",
      "",
      "    def __init__(",
      "        self,",
      "        currency: str = 'USD',",
      "    ) -> None:",
      "        self.currency = currency",
      "",
    ].join("\n");

    const breakingBilling = [
      "DEFAULT_RATE: float = 0.1",
      "def compute_tax(amount: float, tax_rate: float = 0.1, *extra: int, strict: bool = True, **opts: str) -> float:",
      "    return amount * tax_rate",
      "",
    ].join("\n");

    writePkg(dirA, compactBilling);
    writePkg(dirB, reformattedBilling);
    writePkg(dirC, breakingBilling);

    const unit = makeProjectUnit(".", [pr("src")]);
    const ctxA = await openPythonProjectContext({ workspaceRootAbs: dirA, projectUnit: unit, runtime });
    const ctxB = await openPythonProjectContext({ workspaceRootAbs: dirB, projectUnit: unit, runtime });
    const ctxC = await openPythonProjectContext({ workspaceRootAbs: dirC, projectUnit: unit, runtime });
    expect(ctxA.ok && ctxB.ok && ctxC.ok).toBe(true);
    if (!ctxA.ok || !ctxB.ok || !ctxC.ok) return;

    try {
      const snapA = capturePythonPublicApiSnapshot(ctxA.value);
      const snapB = capturePythonPublicApiSnapshot(ctxB.value);
      const snapC = capturePythonPublicApiSnapshot(ctxC.value);
      expect(snapA.ok && snapB.ok && snapC.ok).toBe(true);
      if (!snapA.ok || !snapB.ok || !snapC.ok) return;

      // Formatting, comments, trailing commas, and private method changes MUST produce 0 diff!
      const noDiff = diffPublicApiSnapshots(snapA.value, snapB.value);
      expect(noDiff.comparable).toBe(true);
      expect(noDiff.added).toEqual([]);
      expect(noDiff.removed).toEqual([]);
      expect(noDiff.changed).toEqual([]);

      // Parameter rename + removed class export MUST be caught!
      const breakingDiff = diffPublicApiSnapshots(snapA.value, snapC.value);
      expect(breakingDiff.removed.map((e) => e.name)).toContain("BillingService");
      expect(breakingDiff.changed.map((e) => e.name)).toContain("compute_tax");

      // Explicit entryFiles validation fails closed on empty or missing entries
      const emptyEntry = capturePythonPublicApiSnapshot(ctxA.value, { entryFiles: [] });
      expect(emptyEntry.ok).toBe(false);
      const missingEntry = capturePythonPublicApiSnapshot(ctxA.value, {
        entryFiles: [wp("src/demo/does_not_exist.py")],
      });
      expect(missingEntry.ok).toBe(false);
      expect(PYTHON_PUBLIC_API_LIMITATION).toContain("static Tree-sitter AST signatures");
    } finally {
      ctxA.value.dispose();
      ctxB.value.dispose();
      ctxC.value.dispose();
    }
  });

  it("parses Pyright JSON and Mypy text diagnostics with workspace-relative POSIX paths and zero host path leakage", () => {
    const dir = makeTempDir("fasc-py-diag-");
    const srcFile = path.join(dir, "src", "app.py");
    fs.mkdirSync(path.dirname(srcFile), { recursive: true });
    fs.writeFileSync(srcFile, "x: int = 'bad'\n", "utf8");

    const boundaryRes = createWorkspaceBoundary(dir);
    expect(boundaryRes.ok).toBe(true);
    if (!boundaryRes.ok) return;
    const boundary = boundaryRes.value;

    const pyrightPayload = JSON.stringify({
      generalDiagnostics: [
        {
          file: srcFile,
          severity: "error",
          message: `Cannot assign str to int in ${boundary.canonicalRoot}/src/app.py`,
          rule: "reportAssignmentType",
          range: { start: { line: 0, character: 9 }, end: { line: 0, character: 14 } },
        },
        {
          file: srcFile,
          severity: "warning",
          message: "Unused variable",
          rule: "reportUnusedVariable",
          range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } },
        },
      ],
    });
    const pyrightParsed = parsePyrightJsonDiagnostics({
      stdout: pyrightPayload,
      boundary,
      projectRootAbs: boundary.canonicalRoot,
      sanitizeRoots: [boundary.canonicalRoot],
    });
    expect(pyrightParsed.ok).toBe(true);
    if (pyrightParsed.ok) {
      expect(pyrightParsed.value).toHaveLength(2);
      expect(pyrightParsed.value[0]).toMatchObject({
        code: "reportAssignmentType",
        category: "error",
        file: "src/app.py",
        position: { line: 1, column: 10 },
        source: "pyright",
      });
      expect(pyrightParsed.value[0]?.message).not.toContain(boundary.canonicalRoot);
      expect(pyrightParsed.value[0]?.message).toContain("<workspace>");
    }

    const badJson = parsePyrightJsonDiagnostics({
      stdout: "not-json",
      boundary,
      projectRootAbs: boundary.canonicalRoot,
      sanitizeRoots: [boundary.canonicalRoot],
    });
    expect(badJson.ok).toBe(false);

    const mypyStdout = [
      `${srcFile}:1:10: error: Incompatible types in assignment in ${boundary.canonicalRoot}  [assignment]`,
      `src/app.py:2:1: note: See documentation  [misc]`,
    ].join("\n");
    const mypyParsed = parseMypyTextDiagnostics({
      stdout: mypyStdout,
      boundary,
      projectRootAbs: boundary.canonicalRoot,
      sanitizeRoots: [boundary.canonicalRoot],
    });
    expect(mypyParsed).toHaveLength(2);
    expect(mypyParsed[0]).toMatchObject({
      code: "assignment",
      category: "error",
      file: "src/app.py",
      position: { line: 1, column: 10 },
      source: "mypy",
    });
    expect(mypyParsed[0]?.message).not.toContain(boundary.canonicalRoot);
    expect(mypyParsed[1]?.category).toBe("message");
  });

  it("probes 3-OS Python toolchain prioritizing .venv, skips WindowsApps stubs, handles Mypy fallback, and merges worktree + main-repo .venv PYTHONPATH without overwriting", async () => {
    const dir = makeTempDir("fasc-py-probe-");
    fs.writeFileSync(path.join(dir, "pyproject.toml"), '[project]\nname = "demo"\n', "utf8");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    // Fake .venv with site-packages on both Windows & POSIX conventions
    const venvDir = path.join(dir, ".venv");
    const sitePkg = path.join(venvDir, "Lib", "site-packages");
    fs.mkdirSync(sitePkg, { recursive: true });
    const unit = makeProjectUnit(".", [pr("src")]);

    // 1. Worktree dependency provider discovers read-only .venv site-packages
    const depProvider = createPythonWorktreeDependencyProvider("win32");
    const depRes = await depProvider.resolveDependencyContext({
      strategy: "readonly-fallback",
      canonicalRepoRootAbs: dir,
      projectUnit: unit,
    });
    expect(depRes.ok).toBe(true);
    if (depRes.ok) {
      expect(depRes.value.envOverrides.PYTHONDONTWRITEBYTECODE).toBe("1");
      expect(depRes.value.envOverrides.PYTHONPATH).toBe(fs.realpathSync.native(sitePkg));
      expect(depRes.value.limitations.length).toBeGreaterThanOrEqual(1);
    }

    // 2. Stub runner: python3 fails (WindowsApps stub), python works, pyright missing, mypy works, pytest missing -> unittest fallback
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const runner: PythonProcessRunner = async (opts) => {
      calls.push({ command: opts.command, args: opts.args });
      if (opts.command === "python3") {
        return ok(makeExecOutput({ exitCode: 9009, stderr: "Microsoft Store stub" }));
      }
      if (opts.command === "python" && opts.args[0] === "--version") {
        return ok(makeExecOutput({ stdout: "Python 3.12.4\n" }));
      }
      if (opts.command === "mypy" && opts.args[0] === "--version") {
        return ok(makeExecOutput({ stdout: "mypy 1.11.0\n" }));
      }
      if (opts.command === "mypy") {
        return ok(makeExecOutput({ exitCode: 0, stdout: "" }));
      }
      return err({ code: "SPAWN_FAILED", message: "not found", systemCode: "ENOENT" });
    };

    const verification = createPythonVerificationSupport({ processRunner: runner, platform: "win32" });
    const probed = await verification.probeToolchain({ projectRootAbs: dir, projectUnit: unit });
    expect(probed.typecheck.available).toBe(true);
    expect(probed.typecheck.toolName).toBe("mypy");
    expect(probed.projectTests.available).toBe(true);
    expect(probed.projectTests.toolName).toBe("unittest");

    const diagRes = await verification.collectTypeDiagnostics({
      workspaceRootAbs: dir,
      projectRootAbs: dir,
      projectUnit: unit,
      timeoutMs: 10_000,
    });
    expect(diagRes.ok).toBe(true);
    if (diagRes.ok) {
      expect(diagRes.value.analyzer.name).toBe("mypy");
      expect(diagRes.value.summary.errorCount).toBe(0);
    }

    const testCmdRes = await verification.resolveTestCommand({
      workspaceRootAbs: dir,
      projectRootAbs: dir,
      projectUnit: unit,
    });
    expect(testCmdRes.kind).toBe("command");
    if (testCmdRes.kind === "command") {
      expect(testCmdRes.spec.display).toBe("python -m unittest discover -s tests");
      expect(testCmdRes.spec.envOverrides?.PYTHONDONTWRITEBYTECODE).toBe("1");
      expect(testCmdRes.spec.envOverrides?.PYTHONPATH).toBe(
        fs.realpathSync.native(path.join(dir, "src")),
      );
    }

    // 3. ProjectTestGate merges spec.envOverrides.PYTHONPATH (worktree src FIRST) + input.envOverrides.PYTHONPATH (main .venv site-packages SECOND)
    let capturedEnv: Readonly<Record<string, string>> | undefined;
    const gateReport = await runProjectTestGate({
      workspacePath: dir,
      projectRootPath: ".",
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "test",
        reason: "verify PYTHONPATH merge",
      },
      envOverrides: { PYTHONPATH: fs.realpathSync.native(sitePkg) },
      testCommandResolver: async () => testCmdRes,
      processRunner: {
        run: async (opts) => {
          capturedEnv = opts.envOverrides;
          return ok(makeExecOutput({ exitCode: 0, stdout: "OK\n" }));
        },
      },
    });
    expect(gateReport.status).toBe("passed");
    expect(capturedEnv?.PYTHONPATH).toBe(
      `${fs.realpathSync.native(path.join(dir, "src"))}${path.delimiter}${fs.realpathSync.native(sitePkg)}`,
    );
    expect(capturedEnv?.PYTHONDONTWRITEBYTECODE).toBe("1");

    // 4. Adapter exposes worktreeDependency, verification/patchSupport, and Tier 0 renameSymbol/moveSymbol nativeTransform
    const adapter = createPythonLanguageAdapter({ verification: { processRunner: runner, platform: "win32" } });
    expect(adapter.worktreeDependency).not.toBeNull();
    expect(adapter.nativeTransform).not.toBeNull();
    expect(adapter.capabilities.capabilities.native_move_symbol.status).toBe("partial");
    const moveRes = await adapter.nativeTransform?.planMoveSymbol({
      workspaceRoot: dir,
      symbolId: "sym:v1|src/sample/mod.py|function|run",
      targetPath: "src/sample/other.py",
      allowPlainClass: true,
    });
    expect(moveRes?.ok).toBe(false);
    if (moveRes !== undefined && !moveRes.ok) {
      expect(moveRes.error.code).toBe("TRANSFORM_UNSUPPORTED");
    }
  });
});
