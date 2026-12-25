import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RefactoringFileWriter } from "../../../src/languages/contracts/public.js";
import { createPythonNativeTransformProvider } from "../../../src/languages/python/public.js";
import {
  computeContentFingerprint,
  defaultWorkspaceFileWriter,
} from "../../../src/platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import { createTreeSitterRuntime } from "../../../src/platform/treesitter/index.js";
import { err, ok } from "../../../src/shared/result.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempPythonWorkspace(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-py-rename-unit-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

function readRel(dir: string, rel: string): string {
  return fs.readFileSync(path.join(dir, rel), "utf8");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Python native static renameSymbol (unit)", () => {
  it("plans read-only multi-file rename with relative/absolute imports, aliases, __all__, shadowing, BOM, and CRLF", async () => {
    const modSrc =
      "\uFEFF" +
      [
        "# 中文注释：compute_fee 不应在注释中被替换",
        '__all__ = ["compute_fee", "keep_other"]',
        "",
        "def compute_fee(amount: int) -> int:",
        '    label = "compute_fee"',
        "    return amount + len(label)",
        "",
        "def keep_other(x: int) -> int:",
        "    return compute_fee(x) + 1",
        "",
        "def use_param_shadow(compute_fee: int, fallback: int = compute_fee(5)) -> int:",
        "    return compute_fee + fallback",
        "",
        "def use_local_shadow(x: int) -> int:",
        "    compute_fee = x + 2",
        "    return compute_fee",
        "",
        "def use_comp_and_kw(items: list[int]) -> list[int]:",
        "    def sink(compute_fee: int) -> int:",
        "        return compute_fee",
        "    val = sink(compute_fee=compute_fee(1))",
        "    return [compute_fee + val for compute_fee in [compute_fee(i) for i in items]]",
        "",
      ].join("\r\n");

    const initSrc = [
      "from .mod import compute_fee as public_fee",
      '__all__ = ["public_fee"]',
      "",
    ].join("\n");

    const relConsumerSrc = [
      "from .mod import compute_fee",
      "from .mod import compute_fee as aliased_fee",
      "",
      "def run_rel(v: int) -> int:",
      "    return compute_fee(v) + aliased_fee(v)",
      "",
    ].join("\n");

    const absConsumerSrc = [
      "import demo_pkg.mod",
      "import demo_pkg.mod as m",
      "from demo_pkg import mod",
      "",
      "class Fake:",
      "    def compute_fee(self, x: int) -> int:",
      "        return x",
      "",
      "def run_abs(v: int) -> int:",
      "    fake = Fake()",
      "    return demo_pkg.mod.compute_fee(v) + m.compute_fee(v) + mod.compute_fee(v) + fake.compute_fee(v)",
      "",
      "def shadowed_mod_alias(m: Fake, v: int) -> int:",
      "    return m.compute_fee(v)",
      "",
    ].join("\n");

    const testSrc = [
      "from demo_pkg.mod import compute_fee",
      "",
      "def test_fee() -> None:",
      "    assert compute_fee(1) > 0",
      "",
    ].join("\n");

    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "demo-pkg"\nversion = "0.1.0"\n',
      "src/demo_pkg/__init__.py": initSrc,
      "src/demo_pkg/mod.py": modSrc,
      "src/demo_pkg/rel_consumer.py": relConsumerSrc,
      "src/demo_pkg/abs_consumer.py": absConsumerSrc,
      "tests/test_mod.py": testSrc,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);
      const planRes = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/demo_pkg/mod.py|function|compute_fee",
        newName: "calc_fee",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;

      const plan = planRes.value;
      // Pure read-only planning
      expect(readRel(dir, "src/demo_pkg/mod.py")).toBe(modSrc);
      // Aliased re-export in __init__.py keeps public_fee stable -> Public API unaffected
      expect(plan.affectsPublicApi).toBe(false);
      expect(plan.newSymbolId).toBe("sym:v1|src/demo_pkg/mod.py|function|calc_fee");
      expect(plan.fileChanges.map((c) => c.file)).toEqual([
        "src/demo_pkg/mod.py",
        "src/demo_pkg/__init__.py",
        "src/demo_pkg/abs_consumer.py",
        "src/demo_pkg/rel_consumer.py",
        "tests/test_mod.py",
      ]);

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      if (!applied.ok) return;
      expect(applied.value.operation).toBe("renameSymbol");
      expect(applied.value.syntaxVerified).toBe(true);

      const updatedMod = readRel(dir, "src/demo_pkg/mod.py");
      // BOM & CRLF preserved
      expect(updatedMod.startsWith("\uFEFF")).toBe(true);
      expect(updatedMod.includes("\r\n")).toBe(true);
      // Comment and string literal untouched; __all__ updated
      expect(updatedMod).toContain("# 中文注释：compute_fee 不应在注释中被替换");
      expect(updatedMod).toContain('label = "compute_fee"');
      expect(updatedMod).toContain('__all__ = ["calc_fee", "keep_other"]');
      // Def, call, outer default arg, outer comp iterable & kw value renamed
      expect(updatedMod).toContain("def calc_fee(amount: int) -> int:");
      expect(updatedMod).toContain("return calc_fee(x) + 1");
      expect(updatedMod).toContain("def use_param_shadow(compute_fee: int, fallback: int = calc_fee(5)) -> int:");
      expect(updatedMod).toContain("return compute_fee + fallback");
      expect(updatedMod).toContain("compute_fee = x + 2\r\n    return compute_fee");
      expect(updatedMod).toContain("val = sink(compute_fee=calc_fee(1))");
      expect(updatedMod).toContain("return [compute_fee + val for compute_fee in [calc_fee(i) for i in items]]");

      // __init__.py aliased re-export preserves public_fee alias & __all__
      const updatedInit = readRel(dir, "src/demo_pkg/__init__.py");
      expect(updatedInit).toContain("from .mod import calc_fee as public_fee");
      expect(updatedInit).toContain('__all__ = ["public_fee"]');

      // rel_consumer updates unaliased import+call and only origName in aliased import
      const updatedRel = readRel(dir, "src/demo_pkg/rel_consumer.py");
      expect(updatedRel).toContain("from .mod import calc_fee\n");
      expect(updatedRel).toContain("from .mod import calc_fee as aliased_fee");
      expect(updatedRel).toContain("return calc_fee(v) + aliased_fee(v)");

      // abs_consumer updates dotted/aliased/submodule member accesses; leaves Fake method & shadowed alias untouched
      const updatedAbs = readRel(dir, "src/demo_pkg/abs_consumer.py");
      expect(updatedAbs).toContain("def compute_fee(self, x: int) -> int:");
      expect(updatedAbs).toContain(
        "return demo_pkg.mod.calc_fee(v) + m.calc_fee(v) + mod.calc_fee(v) + fake.compute_fee(v)",
      );
      expect(updatedAbs).toContain("def shadowed_mod_alias(m: Fake, v: int) -> int:\n    return m.compute_fee(v)");

      // test file updated
      const updatedTest = readRel(dir, "tests/test_mod.py");
      expect(updatedTest).toContain("from demo_pkg.mod import calc_fee");
      expect(updatedTest).toContain("assert calc_fee(1) > 0");
    } finally {
      runtime.dispose();
    }
  });

  it("handles unaliased __init__.py re-exports, __all__, transitive consumers, global statements, and publicExportPolicy", async () => {
    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "shop"\nversion = "0.1.0"\n',
      "src/shop/__init__.py": [
        "from .tax import compute_tax",
        "__all__ = ['compute_tax']",
        "",
      ].join("\n"),
      "src/shop/tax.py": [
        "TAX_RATE = 10",
        "",
        "def compute_tax(v: int) -> int:",
        "    global TAX_RATE",
        "    TAX_RATE = TAX_RATE + 0",
        "    return v * TAX_RATE",
        "",
      ].join("\n"),
      "src/shop/sub/client.py": [
        "from .. import compute_tax",
        "import shop",
        "",
        "def run(v: int) -> int:",
        "    return compute_tax(v) + shop.compute_tax(v)",
        "",
      ].join("\n"),
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);

      // Default policy blocks Public API rename through unaliased __init__.py re-export
      const blocked = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/shop/tax.py|function|compute_tax",
        newName: "calc_tax",
      });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.error.code).toBe("PUBLIC_API_RENAME_BLOCKED");

      // defer_to_gate plans cleanly and updates __init__.py + __all__ + transitive consumers
      const deferred = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/shop/tax.py|function|compute_tax",
        newName: "calc_tax",
        publicExportPolicy: "defer_to_gate",
      });
      expect(deferred.ok, JSON.stringify(deferred)).toBe(true);
      if (!deferred.ok) return;
      expect(deferred.value.affectsPublicApi).toBe(true);
      expect(deferred.value.publicApiEntryFilesAffected).toEqual(["src/shop/__init__.py"]);

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan: deferred.value });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      expect(readRel(dir, "src/shop/__init__.py")).toBe(
        "from .tax import calc_tax\n__all__ = ['calc_tax']\n",
      );
      expect(readRel(dir, "src/shop/sub/client.py")).toContain(
        "from .. import calc_tax\nimport shop\n\ndef run(v: int) -> int:\n    return calc_tax(v) + shop.calc_tax(v)",
      );

      // Constant rename with `global` statement inside function
      const constPlan = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/shop/tax.py|constant|TAX_RATE",
        newName: "BASE_TAX_RATE",
      });
      expect(constPlan.ok, JSON.stringify(constPlan)).toBe(true);
      if (!constPlan.ok) return;
      const constApplied = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan: constPlan.value,
      });
      expect(constApplied.ok, JSON.stringify(constApplied)).toBe(true);
      const updatedTax = readRel(dir, "src/shop/tax.py");
      expect(updatedTax).toContain("BASE_TAX_RATE = 10");
      expect(updatedTax).toContain("global BASE_TAX_RATE");
      expect(updatedTax).toContain("BASE_TAX_RATE = BASE_TAX_RATE + 0");
      expect(updatedTax).toContain("return v * BASE_TAX_RATE");
    } finally {
      runtime.dispose();
    }
  });

  it("enforces fail-closed rejection matrix for moveSymbol, names, methods, decorators, wildcards, reflection, dynamic attrs, unprovable consumers, and conflicts", async () => {
    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);

      const expectFail = async (
        input: Parameters<typeof provider.planRenameSymbol>[0],
        expectedCode: string,
      ) => {
        const res = await provider.planRenameSymbol(input);
        expect(res.ok, `expected ${expectedCode}`).toBe(false);
        if (!res.ok) expect(res.error.code).toBe(expectedCode);
      };

      // TS-only moveSymbol option rejected fail-closed
      const moveRes = await provider.planMoveSymbol({
        workspaceRoot: os.tmpdir(),
        symbolId: "sym:v1|src/a.py|function|fn",
        targetPath: "src/b.py",
        allowPlainClass: true,
      });
      expect(moveRes.ok).toBe(false);
      if (!moveRes.ok) expect(moveRes.error.code).toBe("TRANSFORM_UNSUPPORTED");

      // Basic naming, kind, decorator, duplicate, and scope/capture/builtin conflicts
      const baseDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "guards"\nversion = "0.1.0"\n',
        "src/guards/__init__.py": "",
        "src/guards/core.py": [
          "def helper(x: int) -> int:",
          "    return x + len([x])",
          "",
          "def existing(x: int) -> int:",
          "    return x",
          "",
          "def reg(f):",
          "    return f",
          "",
          "@reg",
          "def decorated_fn() -> int:",
          "    return 1",
          "",
          "class Svc:",
          "    def run(self) -> int:",
          "        return helper(1)",
          "",
          "def capture_scope(taken: int) -> int:",
          "    return taken + helper(taken)",
          "",
          "def dup() -> int:",
          "    return 1",
          "",
          "def dup() -> int:",
          "    return 2",
          "",
        ].join("\n"),
        "src/guards/consumer.py": [
          "from .core import helper",
          "consumer_taken = 42",
          "def use_it() -> int:",
          "    return helper(consumer_taken)",
          "",
        ].join("\n"),
      });

      const helperId = "sym:v1|src/guards/core.py|function|helper";
      await expectFail({ workspaceRoot: baseDir, symbolId: helperId, newName: "def" }, "INVALID_NEW_NAME");
      await expectFail({ workspaceRoot: baseDir, symbolId: helperId, newName: "__init__" }, "INVALID_NEW_NAME");
      await expectFail({ workspaceRoot: baseDir, symbolId: helperId, newName: "helper" }, "SAME_SYMBOL_NAME");
      await expectFail(
        { workspaceRoot: baseDir, symbolId: "sym:v1|src/guards/core.py|method|Svc.run", newName: "exec_run" },
        "UNSUPPORTED_SYMBOL_KIND",
      );
      await expectFail(
        { workspaceRoot: baseDir, symbolId: "sym:v1|src/guards/core.py|function|decorated_fn", newName: "plain_fn" },
        "UNSUPPORTED_DECORATOR",
      );
      await expectFail(
        { workspaceRoot: baseDir, symbolId: "sym:v1|src/guards/core.py|function|dup", newName: "dup2" },
        "UNSUPPORTED_DECLARATION_MERGING",
      );
      await expectFail({ workspaceRoot: baseDir, symbolId: helperId, newName: "existing" }, "SYMBOL_NAME_CONFLICT");
      await expectFail({ workspaceRoot: baseDir, symbolId: helperId, newName: "consumer_taken" }, "SYMBOL_NAME_CONFLICT");
      await expectFail({ workspaceRoot: baseDir, symbolId: helperId, newName: "taken" }, "SYMBOL_NAME_CONFLICT");
      await expectFail({ workspaceRoot: baseDir, symbolId: helperId, newName: "len" }, "SYMBOL_NAME_CONFLICT");

      // Wildcard import rejected
      const starDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "star"\nversion = "0.1.0"\n',
        "src/star/__init__.py": "",
        "src/star/mod.py": "def fn() -> int:\n    return 1\n",
        "src/star/other.py": "from .mod import *\n",
      });
      await expectFail(
        { workspaceRoot: starDir, symbolId: "sym:v1|src/star/mod.py|function|fn", newName: "fn2" },
        "UNSAFE_REFERENCE_PATTERN",
      );

      // Dynamic attribute / reflection / globals / inspect / dynamic __all__ rejected
      const dynamicCases: readonly [string, string][] = [
        ["getattr", "from . import mod\nx = getattr(mod, 'fn')\n"],
        ["setattr", "from . import mod\nsetattr(mod, 'fn', lambda: 2)\n"],
        ["globals", "def f():\n    return globals()['fn']\n"],
        ["inspect", "import inspect\ndef f():\n    return inspect.getmembers(object)\n"],
        ["importlib", "import importlib\nm = importlib.import_module('dyn.mod')\n"],
        ["dunder_dict", "from . import mod\nx = mod.__dict__['fn']\n"],
      ];
      for (const [label, extraCode] of dynamicCases) {
        const dynDir = createTempPythonWorkspace({
          "pyproject.toml": `[project]\nname = "dyn_${label}"\nversion = "0.1.0"\n`,
          "src/dyn/__init__.py": "",
          "src/dyn/mod.py": "def fn() -> int:\n    return 1\n",
          "src/dyn/extra.py": extraCode,
        });
        await expectFail(
          { workspaceRoot: dynDir, symbolId: "sym:v1|src/dyn/mod.py|function|fn", newName: "fn2" },
          "UNSAFE_DYNAMIC_USAGE",
        );
      }

      // Dynamic __all__ rejected
      const dynAllDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "dynall"\nversion = "0.1.0"\n',
        "src/dynall/__init__.py": "",
        "src/dynall/mod.py": '__all__ = ["fn"] + ["other"]\ndef fn() -> int:\n    return 1\n',
      });
      await expectFail(
        { workspaceRoot: dynAllDir, symbolId: "sym:v1|src/dynall/mod.py|function|fn", newName: "fn2" },
        "UNSAFE_DYNAMIC_USAGE",
      );

      // Unresolved internal import, non-top-level lazy import, and escaping module alias rejected
      const unresolvedDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "unres"\nversion = "0.1.0"\n',
        "src/unres/__init__.py": "",
        "src/unres/mod.py": "def fn() -> int:\n    return 1\n",
        "src/unres/broken.py": "from .missing import something\n",
      });
      await expectFail(
        { workspaceRoot: unresolvedDir, symbolId: "sym:v1|src/unres/mod.py|function|fn", newName: "fn2" },
        "UNSAFE_REFERENCE_PATTERN",
      );

      const lazyDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "lazy"\nversion = "0.1.0"\n',
        "src/lazy/__init__.py": "",
        "src/lazy/mod.py": "def fn() -> int:\n    return 1\n",
        "src/lazy/use.py": "def run():\n    from .mod import fn\n    return fn()\n",
      });
      await expectFail(
        { workspaceRoot: lazyDir, symbolId: "sym:v1|src/lazy/mod.py|function|fn", newName: "fn2" },
        "UNSAFE_REFERENCE_PATTERN",
      );

      const escapeDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "esc"\nversion = "0.1.0"\n',
        "src/esc/__init__.py": "",
        "src/esc/mod.py": "def fn() -> int:\n    return 1\n",
        "src/esc/use.py": "from . import mod as m\ndef run(cb):\n    return cb(m)\n",
      });
      await expectFail(
        { workspaceRoot: escapeDir, symbolId: "sym:v1|src/esc/mod.py|function|fn", newName: "fn2" },
        "UNSAFE_REFERENCE_PATTERN",
      );
    } finally {
      runtime.dispose();
    }
  });

  it("rolls back all written files locally on fingerprint mismatch, write failure, and post-write syntax/indentation error", async () => {
    const modSrc = "def helper() -> int:\n    return 7\n";
    const useSrc = "from .mod import helper\n\ndef use_helper() -> int:\n    return helper() + 1\n";
    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "rb"\nversion = "0.1.0"\n',
      "src/rb/__init__.py": "",
      "src/rb/mod.py": modSrc,
      "src/rb/use.py": useSrc,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);
      const staleSource = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/rb/mod.py|function|helper",
        newName: "compute",
        expectedSourceFingerprint: "deadbeef",
      });
      expect(staleSource.ok).toBe(false);
      if (!staleSource.ok) expect(staleSource.error.code).toBe("STALE_SOURCE_FINGERPRINT");

      const planRes = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/rb/mod.py|function|helper",
        newName: "compute",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;
      const plan = planRes.value;

      // Tampered plan fingerprint rejected before writing
      const tampered = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan: { ...plan, planFingerprint: "00000000" },
      });
      expect(tampered.ok).toBe(false);
      if (!tampered.ok) expect(tampered.error.code).toBe("STALE_PLAN_FINGERPRINT");

      const boundaryRes = createWorkspaceBoundary(dir);
      expect(boundaryRes.ok).toBe(true);
      if (!boundaryRes.ok) return;
      const boundary = boundaryRes.value;

      // Write failure on 2nd file rolls back 1st file completely
      let writes = 0;
      const failOnSecond: RefactoringFileWriter = {
        writeFile(wp: WorkspacePath, content: string) {
          writes += 1;
          if (writes === 2) {
            return err({ code: "DISK_FULL", message: "simulated disk write failure" });
          }
          const res = defaultWorkspaceFileWriter.writeFile(boundary, wp, content);
          return res.ok ? ok(undefined) : err({ code: res.error.code, message: res.error.message });
        },
      };

      const failWrite = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan,
        fileWriter: failOnSecond,
      });
      expect(failWrite.ok).toBe(false);
      if (!failWrite.ok) expect(failWrite.error.code).toBe("FS_WRITE_FAILED");
      expect(readRel(dir, "src/rb/mod.py")).toBe(modSrc);
      expect(readRel(dir, "src/rb/use.py")).toBe(useSrc);

      // Post-write syntax corruption rolls back all files completely
      let corruptOnce = true;
      const corruptWriter: RefactoringFileWriter = {
        writeFile(wp: WorkspacePath, content: string) {
          const payload = corruptOnce && wp === "src/rb/use.py" ? "def broken(:\n    pass\n" : content;
          if (wp === "src/rb/use.py") corruptOnce = false;
          const res = defaultWorkspaceFileWriter.writeFile(boundary, wp, payload);
          return res.ok ? ok(undefined) : err({ code: res.error.code, message: res.error.message });
        },
      };

      const parseFail = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan,
        fileWriter: corruptWriter,
      });
      expect(parseFail.ok).toBe(false);
      if (!parseFail.ok) expect(parseFail.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(computeContentFingerprint(readRel(dir, "src/rb/mod.py"))).toBe(
        computeContentFingerprint(modSrc),
      );
      expect(computeContentFingerprint(readRel(dir, "src/rb/use.py"))).toBe(
        computeContentFingerprint(useSrc),
      );

      // Post-write mixed tabs/spaces indentation error rolls back all files
      let tabCorruptOnce = true;
      const tabWriter: RefactoringFileWriter = {
        writeFile(wp: WorkspacePath, content: string) {
          const payload =
            tabCorruptOnce && wp === "src/rb/use.py"
              ? "from .mod import compute\ndef use_helper() -> int:\n\t  return compute()\n"
              : content;
          if (wp === "src/rb/use.py") tabCorruptOnce = false;
          const res = defaultWorkspaceFileWriter.writeFile(boundary, wp, payload);
          return res.ok ? ok(undefined) : err({ code: res.error.code, message: res.error.message });
        },
      };
      const indentFail = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan,
        fileWriter: tabWriter,
      });
      expect(indentFail.ok).toBe(false);
      if (!indentFail.ok) expect(indentFail.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(readRel(dir, "src/rb/mod.py")).toBe(modSrc);
      expect(readRel(dir, "src/rb/use.py")).toBe(useSrc);
    } finally {
      runtime.dispose();
    }
  });

  it("renames top-level classes across TYPE_CHECKING imports and rejects PEP 562 __getattr__ and custom metaclasses", async () => {
    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "models"\nversion = "0.1.0"\n',
      "src/models/__init__.py": "",
      "src/models/types.py": [
        "class Invoice:",
        "    def total(self) -> int:",
        "        return 1",
        "",
        "class Meta(type):",
        "    pass",
        "",
        "class DynamicModel(metaclass=Meta):",
        "    pass",
        "",
      ].join("\n"),
      "src/models/service.py": [
        "from typing import TYPE_CHECKING",
        "if TYPE_CHECKING:",
        "    from .types import Invoice",
        "",
        "def accept(item: Invoice) -> Invoice:",
        "    return item",
        "",
      ].join("\n"),
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);
      const metaRes = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/models/types.py|class|DynamicModel",
        newName: "StaticModel",
      });
      expect(metaRes.ok).toBe(false);
      if (!metaRes.ok) expect(metaRes.error.code).toBe("UNSAFE_DYNAMIC_USAGE");

      const classPlan = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/models/types.py|class|Invoice",
        newName: "BillingInvoice",
        publicApiScope: { mode: "application" },
      });
      expect(classPlan.ok, JSON.stringify(classPlan)).toBe(true);
      if (!classPlan.ok) return;
      const applied = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan: classPlan.value,
      });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      expect(readRel(dir, "src/models/types.py")).toContain("class BillingInvoice:");
      expect(readRel(dir, "src/models/service.py")).toContain("from .types import BillingInvoice");
      expect(readRel(dir, "src/models/service.py")).toContain(
        "def accept(item: BillingInvoice) -> BillingInvoice:",
      );

      // PEP 562 module __getattr__ hook rejected
      const pep562Dir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "pep562"\nversion = "0.1.0"\n',
        "src/pep562/__init__.py": "",
        "src/pep562/mod.py": [
          "def helper() -> int:",
          "    return 1",
          "",
          "def __getattr__(name: str):",
          "    raise AttributeError(name)",
          "",
        ].join("\n"),
      });
      const hookRes = await provider.planRenameSymbol({
        workspaceRoot: pep562Dir,
        symbolId: "sym:v1|src/pep562/mod.py|function|helper",
        newName: "calc",
      });
      expect(hookRes.ok).toBe(false);
      if (!hookRes.ok) expect(hookRes.error.code).toBe("UNSAFE_DYNAMIC_USAGE");
    } finally {
      runtime.dispose();
    }
  });
});
