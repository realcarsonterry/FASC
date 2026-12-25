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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-py-move-unit-"));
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

describe("Python native static moveSymbol (unit)", () => {
  it("moves top-level function into an existing module, updates relative/absolute/aliased/split imports, __init__.py re-exports, __all__, comments, BOM, and CRLF", async () => {
    const sourceSrc =
      "\uFEFF" +
      [
        "from math import floor",
        "from .shared import scale_value",
        "",
        '__all__ = ["compute_fee", "keep_other"]',
        "",
        "# Leading doc comment owned by compute_fee",
        "# Preserves indentation and body comments verbatim",
        "def compute_fee(amount: int) -> int:",
        "    # inner body comment",
        "    if amount <= 0:",
        "        return 0",
        "    return floor(scale_value(amount) / 10)",
        "",
        "",
        "def keep_other(x: int) -> int:",
        "    return scale_value(x) + 1",
        "",
      ].join("\r\n");

    const targetSrc = [
      '__all__ = ["existing_helper"]',
      "",
      "def existing_helper(v: int) -> int:",
      "    return v * 2",
      "",
    ].join("\n");

    const initSrc = [
      "from .billing import compute_fee, keep_other",
      '__all__ = ["compute_fee", "keep_other"]',
      "",
    ].join("\n");

    const relConsumerSrc = [
      "from .billing import compute_fee as aliased_fee",
      "",
      "def run_rel(v: int) -> int:",
      "    return aliased_fee(v)",
      "",
    ].join("\n");

    const subConsumerSrc = [
      "from ..billing import compute_fee",
      "",
      "def run_sub(v: int) -> int:",
      "    return compute_fee(v)",
      "",
    ].join("\n");

    const absTestSrc = [
      "from demo_pkg.billing import compute_fee",
      "",
      "def test_fee() -> None:",
      "    assert compute_fee(100) >= 0",
      "",
    ].join("\n");

    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "demo-pkg"\nversion = "0.1.0"\n',
      "src/demo_pkg/__init__.py": initSrc,
      "src/demo_pkg/shared.py": "def scale_value(n: int) -> int:\n    return n * 3\n",
      "src/demo_pkg/billing.py": sourceSrc,
      "src/demo_pkg/sub/__init__.py": "",
      "src/demo_pkg/sub/fees.py": targetSrc,
      "src/demo_pkg/rel_consumer.py": relConsumerSrc,
      "src/demo_pkg/sub/sub_consumer.py": subConsumerSrc,
      "tests/test_billing.py": absTestSrc,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);
      const planRes = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/demo_pkg/billing.py|function|compute_fee",
        targetPath: "src/demo_pkg/sub/fees.py",
        preserveReExport: false,
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;

      const plan = planRes.value;
      // Read-only plan leaves disk untouched
      expect(readRel(dir, "src/demo_pkg/billing.py")).toBe(sourceSrc);
      expect(plan.operation).toBe("moveSymbol");
      expect(plan.symbolKind).toBe("function");
      expect(plan.targetExisted).toBe(true);
      expect(plan.preserveReExport).toBe(false);
      expect(plan.reExport).toBeNull();
      expect(plan.importUpdates.map((u) => [u.file, u.targetSpecifier, u.kind])).toEqual([
        ["src/demo_pkg/__init__.py", ".sub.fees", "re-export"],
        ["src/demo_pkg/rel_consumer.py", ".sub.fees", "aliased-import"],
        ["src/demo_pkg/sub/sub_consumer.py", ".fees", "value-import"],
        ["tests/test_billing.py", "demo_pkg.sub.fees", "value-import"],
      ]);

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      if (!applied.ok) return;
      expect(applied.value.operation).toBe("moveSymbol");
      expect(applied.value.syntaxVerified).toBe(true);

      // Source: BOM & CRLF preserved, compute_fee removed, unused `floor` removed, `scale_value` kept, __all__ updated
      const updatedSource = readRel(dir, "src/demo_pkg/billing.py");
      expect(updatedSource.startsWith("\uFEFF")).toBe(true);
      expect(updatedSource.includes("\r\n")).toBe(true);
      expect(updatedSource).not.toContain("def compute_fee");
      expect(updatedSource).not.toContain("from math import floor");
      expect(updatedSource).toContain("from .shared import scale_value");
      expect(updatedSource).toContain('__all__ = ["keep_other"]');
      expect(updatedSource).toContain("def keep_other");

      // Target: __all__ updated, relative import recomputed to `from ..shared import scale_value`, leading comments & body intact
      const updatedTarget = readRel(dir, "src/demo_pkg/sub/fees.py");
      expect(updatedTarget).toContain("from math import floor");
      expect(updatedTarget).toContain("from ..shared import scale_value");
      expect(updatedTarget).toContain('__all__ = ["existing_helper", "compute_fee"]');
      expect(updatedTarget).toContain("# Leading doc comment owned by compute_fee");
      expect(updatedTarget).toContain("    # inner body comment\n    if amount <= 0:\n        return 0");

      // Consumers: __init__.py split cleanly, alias preserved, relative path recomputed, absolute test updated
      const updatedInit = readRel(dir, "src/demo_pkg/__init__.py");
      expect(updatedInit).toContain("from .billing import keep_other\nfrom .sub.fees import compute_fee");
      expect(updatedInit).toContain('__all__ = ["compute_fee", "keep_other"]');
      expect(readRel(dir, "src/demo_pkg/rel_consumer.py")).toContain(
        "from .sub.fees import compute_fee as aliased_fee",
      );
      expect(readRel(dir, "src/demo_pkg/sub/sub_consumer.py")).toContain(
        "from .fees import compute_fee",
      );
      expect(readRel(dir, "tests/test_billing.py")).toContain(
        "from demo_pkg.sub.fees import compute_fee",
      );
    } finally {
      runtime.dispose();
    }
  });

  it("creates a brand-new target module preserving __future__ annotations, re-export in source, and recursive self-calls", async () => {
    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "fibpkg"\nversion = "0.1.0"\n',
      "src/fibpkg/__init__.py": "",
      "src/fibpkg/math_ops.py": [
        "from __future__ import annotations",
        "",
        '__all__ = ["factorial", "double_fact"]',
        "",
        "def factorial(n: int) -> int:",
        "    if n <= 1:",
        "        return 1",
        "    return n * factorial(n - 1)",
        "",
        "def double_fact(n: int) -> int:",
        "    return factorial(n) * 2",
        "",
      ].join("\n"),
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);
      const planRes = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/fibpkg/math_ops.py|function|factorial",
        targetPath: "src/fibpkg/factorial_ops.py",
        preserveReExport: true,
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;
      expect(planRes.value.targetExisted).toBe(false);
      expect(planRes.value.preserveReExport).toBe(true);
      expect(planRes.value.sourceStillReferencesSymbol).toBe(true);
      expect(planRes.value.reExport).toMatchObject({
        file: "src/fibpkg/math_ops.py",
        targetSpecifier: ".factorial_ops",
        symbolName: "factorial",
      });

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan: planRes.value });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);

      const newTarget = readRel(dir, "src/fibpkg/factorial_ops.py");
      expect(newTarget).toContain("from __future__ import annotations");
      expect(newTarget).toContain("def factorial(n: int) -> int:");
      expect(newTarget).toContain("return n * factorial(n - 1)");

      const updatedSource = readRel(dir, "src/fibpkg/math_ops.py");
      expect(updatedSource).toContain("from __future__ import annotations\nfrom .factorial_ops import factorial");
      expect(updatedSource).toContain('__all__ = ["factorial", "double_fact"]');
      expect(updatedSource).toContain("def double_fact(n: int) -> int:");
      expect(updatedSource).not.toContain("def factorial");
    } finally {
      runtime.dispose();
    }
  });

  it("enforces fail-closed rejection matrix with verified_patch hint across all unsafe Python move scenarios", async () => {
    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);
      const expectFail = async (
        input: Parameters<typeof provider.planMoveSymbol>[0],
        expectedCode: string,
        requireFallbackHint = true,
      ) => {
        const res = await provider.planMoveSymbol(input);
        expect(res.ok, `expected ${expectedCode} for ${input.symbolId}`).toBe(false);
        if (!res.ok) {
          expect(res.error.code, JSON.stringify(res.error)).toBe(expectedCode);
          if (requireFallbackHint) {
            expect(res.error.message).toContain("verified_patch");
          }
        }
      };

      const coreDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "guards"\nversion = "0.1.0"\n',
        "src/guards/__init__.py": "",
        "src/guards/mod.py": [
          "CACHE = {}",
          "COUNTER = 0",
          "",
          "def _private_helper(x: int) -> int:",
          "    return x + 1",
          "",
          "def reg(f):",
          "    return f",
          "",
          "@reg",
          "def decorated_fn(x: int) -> int:",
          "    return x",
          "",
          "def uses_mutable(k: str, v: int) -> int:",
          "    CACHE[k] = v",
          "    return v",
          "",
          "def uses_global() -> int:",
          "    global COUNTER",
          "    COUNTER += 1",
          "    return COUNTER",
          "",
          "def uses_private(x: int) -> int:",
          "    return _private_helper(x)",
          "",
          "def uses_file_dunder() -> str:",
          "    return __file__",
          "",
          "def clean_fn(x: int) -> int:",
          "    return x + 2",
          "",
          "class Svc:",
          "    def run(self, x: int) -> int:",
          "        return x",
          "",
        ].join("\n"),
        "src/guards/existing.py": [
          "def clean_fn(x: int) -> int:",
          "    return x * 10",
          "",
        ].join("\n"),
      });

      // Decorated, mutable state, global, private dep, position-sensitive __file__, non-top-level method/class, conflict, TS options, boundaries
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|function|decorated_fn", targetPath: "src/guards/out.py" },
        "UNSUPPORTED_DECORATOR",
      );
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|function|uses_mutable", targetPath: "src/guards/out.py" },
        "MODULE_MUTABLE_STATE_BLOCKED",
      );
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|function|uses_global", targetPath: "src/guards/out.py" },
        "MODULE_MUTABLE_STATE_BLOCKED",
      );
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|function|uses_private", targetPath: "src/guards/out.py" },
        "PRIVATE_DEPENDENCY_BLOCKED",
      );
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|function|uses_file_dunder", targetPath: "src/guards/out.py" },
        "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      );
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|method|Svc.run", targetPath: "src/guards/out.py" },
        "UNSUPPORTED_SYMBOL_KIND",
      );
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|class|Svc", targetPath: "src/guards/out.py" },
        "UNSUPPORTED_SYMBOL_KIND",
      );
      await expectFail(
        { workspaceRoot: coreDir, symbolId: "sym:v1|src/guards/mod.py|function|clean_fn", targetPath: "src/guards/existing.py" },
        "TARGET_SYMBOL_CONFLICT",
      );
      await expectFail(
        {
          workspaceRoot: coreDir,
          symbolId: "sym:v1|src/guards/mod.py|function|clean_fn",
          targetPath: "src/guards/out.py",
          closure: { includePrivateDependencies: true, maxSymbols: 5 },
        },
        "TRANSFORM_UNSUPPORTED",
      );
      await expectFail(
        {
          workspaceRoot: coreDir,
          symbolId: "sym:v1|src/guards/mod.py|function|clean_fn",
          targetPath: "tests/test_out.py",
        },
        "INVALID_TARGET_PATH",
      );
      await expectFail(
        {
          workspaceRoot: coreDir,
          symbolId: "sym:v1|src/guards/mod.py|function|clean_fn",
          targetPath: "src/guards/mod.py",
        },
        "SAME_SOURCE_AND_TARGET",
        false,
      );

      // Circular import introduced: target already imports source, and source needs to re-export/import from target
      const cycleDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "cyc"\nversion = "0.1.0"\n',
        "src/cyc/__init__.py": "",
        "src/cyc/a.py": [
          "def keep_in_a() -> int:",
          "    return 1",
          "",
          "def move_me(x: int) -> int:",
          "    return x + 1",
          "",
        ].join("\n"),
        "src/cyc/b.py": [
          "from .a import keep_in_a",
          "",
          "def use_a() -> int:",
          "    return keep_in_a()",
          "",
        ].join("\n"),
      });
      await expectFail(
        {
          workspaceRoot: cycleDir,
          symbolId: "sym:v1|src/cyc/a.py|function|move_me",
          targetPath: "src/cyc/b.py",
          preserveReExport: true,
        },
        "CYCLE_INTRODUCED",
      );

      // Wildcard import rejected
      const starDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "star"\nversion = "0.1.0"\n',
        "src/star/__init__.py": "",
        "src/star/a.py": "def fn() -> int:\n    return 1\n",
        "src/star/c.py": "from .a import *\n",
      });
      await expectFail(
        { workspaceRoot: starDir, symbolId: "sym:v1|src/star/a.py|function|fn", targetPath: "src/star/b.py" },
        "UNSAFE_REFERENCE_PATTERN",
      );

      // Dynamic attribute / reflection rejected
      const dynDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "dyn"\nversion = "0.1.0"\n',
        "src/dyn/__init__.py": "",
        "src/dyn/a.py": "def fn() -> int:\n    return 1\n",
        "src/dyn/c.py": "from . import a\nval = getattr(a, 'fn')\n",
      });
      await expectFail(
        { workspaceRoot: dynDir, symbolId: "sym:v1|src/dyn/a.py|function|fn", targetPath: "src/dyn/b.py" },
        "UNSAFE_DYNAMIC_USAGE",
      );

      // Consumer module-attribute access with preserveReExport: false rejected
      const attrDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "attr"\nversion = "0.1.0"\n',
        "src/attr/__init__.py": "",
        "src/attr/a.py": "def fn() -> int:\n    return 1\n",
        "src/attr/c.py": "from . import a\ndef run() -> int:\n    return a.fn()\n",
      });
      await expectFail(
        {
          workspaceRoot: attrDir,
          symbolId: "sym:v1|src/attr/a.py|function|fn",
          targetPath: "src/attr/b.py",
          preserveReExport: false,
        },
        "UNSAFE_REFERENCE_PATTERN",
      );

      // Comment ownership unclear (glued directive or glued between decls)
      const commentDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "cmt"\nversion = "0.1.0"\n',
        "src/cmt/__init__.py": "",
        "src/cmt/a.py": [
          "def first() -> int:",
          "    return 1",
          "# ambiguous comment with no blank line above",
          "def second() -> int:",
          "    return 2",
          "",
        ].join("\n"),
      });
      await expectFail(
        { workspaceRoot: commentDir, symbolId: "sym:v1|src/cmt/a.py|function|second", targetPath: "src/cmt/b.py" },
        "COMMENT_OWNERSHIP_UNCLEAR",
      );
    } finally {
      runtime.dispose();
    }
  });

  it("rolls back created target file and all modified files locally on write failure and post-write syntax/indentation errors", async () => {
    const sourceSrc = "def helper(x: int) -> int:\n    return x + 1\n";
    const consumerSrc = "from .mod import helper\n\ndef run(v: int) -> int:\n    return helper(v)\n";
    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "rb"\nversion = "0.1.0"\n',
      "src/rb/__init__.py": "",
      "src/rb/mod.py": sourceSrc,
      "src/rb/use.py": consumerSrc,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);
      const planRes = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/rb/mod.py|function|helper",
        targetPath: "src/rb/new_mod.py",
        preserveReExport: false,
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;
      const plan = planRes.value;

      // Tampered plan fingerprint rejected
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

      // Write failure on 3rd file deletes newly created target and restores source
      let writes = 0;
      const failOnThird: RefactoringFileWriter = {
        writeFile(wp: WorkspacePath, content: string) {
          writes += 1;
          if (writes === 3) return err({ code: "DISK_FULL", message: "simulated write error" });
          const res = defaultWorkspaceFileWriter.writeFile(boundary, wp, content);
          return res.ok ? ok(undefined) : err({ code: res.error.code, message: res.error.message });
        },
      };
      const failWrite = await provider.applyTransformPlan({ workspaceRoot: dir, plan, fileWriter: failOnThird });
      expect(failWrite.ok).toBe(false);
      if (!failWrite.ok) expect(failWrite.error.code).toBe("FS_WRITE_FAILED");
      expect(fs.existsSync(path.join(dir, "src/rb/new_mod.py"))).toBe(false);
      expect(readRel(dir, "src/rb/mod.py")).toBe(sourceSrc);
      expect(readRel(dir, "src/rb/use.py")).toBe(consumerSrc);

      // Post-write mixed-indentation corruption deletes created target and restores all files
      let corruptOnce = true;
      const corruptIndentWriter: RefactoringFileWriter = {
        writeFile(wp: WorkspacePath, content: string) {
          const payload =
            corruptOnce && wp === "src/rb/new_mod.py"
              ? "def helper(x: int) -> int:\n\t  return x + 1\n"
              : content;
          if (wp === "src/rb/new_mod.py") corruptOnce = false;
          const res = defaultWorkspaceFileWriter.writeFile(boundary, wp, payload);
          return res.ok ? ok(undefined) : err({ code: res.error.code, message: res.error.message });
        },
      };
      const parseFail = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan,
        fileWriter: corruptIndentWriter,
      });
      expect(parseFail.ok).toBe(false);
      if (!parseFail.ok) expect(parseFail.error.code).toBe("POST_WRITE_PARSE_FAILED");
      expect(fs.existsSync(path.join(dir, "src/rb/new_mod.py"))).toBe(false);
      expect(computeContentFingerprint(readRel(dir, "src/rb/mod.py"))).toBe(
        computeContentFingerprint(sourceSrc),
      );
      expect(computeContentFingerprint(readRel(dir, "src/rb/use.py"))).toBe(
        computeContentFingerprint(consumerSrc),
      );
    } finally {
      runtime.dispose();
    }
  });

  it("handles immutable exported constants, TYPE_CHECKING imports, tuple __all__, multiline import splits, and additional guard boundaries", async () => {
    const dir = createTempPythonWorkspace({
      "pyproject.toml": '[project]\nname = "extra"\nversion = "0.1.0"\n',
      "src/extra/__init__.py": [
        "from .src_mod import (",
        "    compute_rate,",
        "    other_fn,",
        ")",
        '__all__ = ("compute_rate", "other_fn")',
        "",
      ].join("\n"),
      "src/extra/models.py": "class Order:\n    pass\n",
      "src/extra/src_mod.py": [
        "from __future__ import annotations",
        "from typing import TYPE_CHECKING",
        "if TYPE_CHECKING:",
        "    from .models import Order",
        "",
        "BASE_RATE = 5",
        '__all__ = ("BASE_RATE", "compute_rate", "other_fn")',
        "",
        "def compute_rate(order: Order, n: int) -> int:",
        "    return n * BASE_RATE",
        "",
        "def other_fn() -> int:",
        "    return 1",
        "",
      ].join("\n"),
      "src/extra/target_mod.py": [
        "from __future__ import annotations",
        '__all__ = ("existing",)',
        "",
        "def existing() -> int:",
        "    return 0",
        "",
      ].join("\n"),
      "src/extra/no_future.py": "def other() -> int:\n    return 0\n",
      "src/extra/side_effect.py": "print('init')\n\ndef fn() -> int:\n    return 1\n",
      "src/extra/shadow_builtin.py": "len = 99\n",
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createPythonNativeTransformProvider(runtime);

      // Existing target without __future__ annotations rejected when source has __future__ + annotated fn
      const futureMismatch = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/extra/src_mod.py|function|compute_rate",
        targetPath: "src/extra/no_future.py",
        preserveReExport: false,
      });
      expect(futureMismatch.ok).toBe(false);
      if (!futureMismatch.ok) expect(futureMismatch.error.code).toBe("POSITION_SENSITIVE_SEMANTICS_BLOCKED");

      // Top-level side effect rejected
      const sideEff = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/extra/side_effect.py|function|fn",
        targetPath: "src/extra/out.py",
      });
      expect(sideEff.ok).toBe(false);
      if (!sideEff.ok) expect(sideEff.error.code).toBe("TOP_LEVEL_SIDE_EFFECT_BLOCKED");

      // Target shadowing builtin used by moved function rejected
      const shadowDir = createTempPythonWorkspace({
        "pyproject.toml": '[project]\nname = "sh"\nversion = "0.1.0"\n',
        "src/sh/__init__.py": "",
        "src/sh/a.py": "def count_items(xs: list[int]) -> int:\n    return len(xs)\n",
        "src/sh/b.py": "len = 42\n",
      });
      const shadowErr = await provider.planMoveSymbol({
        workspaceRoot: shadowDir,
        symbolId: "sym:v1|src/sh/a.py|function|count_items",
        targetPath: "src/sh/b.py",
      });
      expect(shadowErr.ok).toBe(false);
      if (!shadowErr.ok) expect(shadowErr.error.code).toBe("TARGET_SYMBOL_CONFLICT");

      // Clean move with exported immutable constant + TYPE_CHECKING import + tuple __all__ + multiline split
      const planRes = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|src/extra/src_mod.py|function|compute_rate",
        targetPath: "src/extra/target_mod.py",
        preserveReExport: false,
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan: planRes.value });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);

      const updatedTarget = readRel(dir, "src/extra/target_mod.py");
      expect(updatedTarget).toContain("from .src_mod import BASE_RATE");
      expect(updatedTarget).toContain("if TYPE_CHECKING:\n    from .models import Order");
      expect(updatedTarget).toContain('__all__ = ("existing", "compute_rate")');
      expect(readRel(dir, "src/extra/src_mod.py")).toContain('__all__ = ("BASE_RATE", "other_fn")');
      expect(readRel(dir, "src/extra/__init__.py")).toContain("from .target_mod import compute_rate");
    } finally {
      runtime.dispose();
    }
  });
});
