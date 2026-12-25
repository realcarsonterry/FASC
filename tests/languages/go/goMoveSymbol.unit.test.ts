import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RefactoringFileWriter } from "../../../src/languages/contracts/public.js";
import { createGoNativeTransformProvider } from "../../../src/languages/go/public.js";
import {
  computeContentFingerprint,
  defaultWorkspaceFileWriter,
} from "../../../src/platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import { createTreeSitterRuntime } from "../../../src/platform/treesitter/index.js";
import { err, ok } from "../../../src/shared/result.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempGoWorkspace(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-go-move-unit-"));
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

describe("Go native conservative moveSymbol (unit)", () => {
  it("moves standalone function into an existing same-package file, migrates imports, cleans unused imports, and preserves //go:build, comments, and CRLF", async () => {
    const sourceSrc = [
      "// Copyright header for engine.go",
      "//go:build linux",
      "",
      "package billing",
      "",
      "import (",
      '\t"errors"',
      '\t"fmt"',
      '\tstr "strings"',
      '\t"time"',
      ")",
      "",
      "// FormatReceipt formats a billing receipt with timestamp.",
      "func FormatReceipt(code string, at time.Time) (string, error) {",
      "\tif str.TrimSpace(code) == \"\" {",
      '\t\treturn "", errors.New("empty code")',
      "\t}",
      '\treturn fmt.Sprintf("%s@%d", str.ToUpper(code), at.Unix()), nil',
      "}",
      "",
      "// ShadowTest shadows fmt as a parameter so fmt is NOT used here.",
      "func ShadowTest(fmt string) error {",
      '\tif fmt == "" {',
      '\t\treturn errors.New("empty")',
      "\t}",
      "\treturn nil",
      "}",
      "",
    ].join("\r\n");

    const targetSrc = [
      "// File header for formatting.go",
      "//go:build linux",
      "",
      "package billing",
      "",
      'import "errors"',
      "",
      "func existingHelper(x string) error {",
      '\tif x == "" {',
      '\t\treturn errors.New("bad")',
      "\t}",
      "\treturn nil",
      "}",
      "",
    ].join("\n");

    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/demo\n\ngo 1.22\n",
      "internal/billing/engine.go": sourceSrc,
      "internal/billing/formatting.go": targetSrc,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      const planRes = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|internal/billing/engine.go|function|FormatReceipt",
        targetPath: "internal/billing/formatting.go",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;

      const plan = planRes.value;
      // Read-only plan must not touch disk
      expect(readRel(dir, "internal/billing/engine.go")).toBe(sourceSrc);
      expect(readRel(dir, "internal/billing/formatting.go")).toBe(targetSrc);
      expect(plan.operation).toBe("moveSymbol");
      expect(plan.targetExisted).toBe(true);
      expect(plan.wasExported).toBe(true);
      expect(plan.fileChanges.map((c) => `${c.file}:${c.action}`)).toEqual([
        "internal/billing/engine.go:modify",
        "internal/billing/formatting.go:modify",
      ]);

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      if (!applied.ok) return;
      expect(applied.value.operation).toBe("moveSymbol");
      expect(applied.value.syntaxVerified).toBe(true);

      const updatedSource = readRel(dir, "internal/billing/engine.go");
      // Preserves CRLF, copyright header, //go:build linux, and ShadowTest
      expect(updatedSource.includes("\r\n")).toBe(true);
      expect(updatedSource).toContain("// Copyright header for engine.go\r\n//go:build linux\r\n");
      expect(updatedSource).not.toContain("func FormatReceipt");
      expect(updatedSource).not.toContain("// FormatReceipt formats");
      // errors stays (used by ShadowTest); fmt, str "strings", and time removed!
      expect(updatedSource).toContain('"errors"');
      expect(updatedSource).not.toContain('"fmt"');
      expect(updatedSource).not.toContain('"strings"');
      expect(updatedSource).not.toContain('"time"');
      expect(updatedSource).toContain("func ShadowTest(fmt string) error");

      const updatedTarget = readRel(dir, "internal/billing/formatting.go");
      // Preserves LF, target header, //go:build linux, deduplicates "errors", adds fmt/str/time
      expect(updatedTarget.includes("\r\n")).toBe(false);
      expect(updatedTarget).toContain("// File header for formatting.go\n//go:build linux\n");
      expect(updatedTarget.match(/"errors"/g)).toHaveLength(1);
      expect(updatedTarget).toContain('"fmt"');
      expect(updatedTarget).toContain('str "strings"');
      expect(updatedTarget).toContain('"time"');
      expect(updatedTarget).toContain("// FormatReceipt formats a billing receipt with timestamp.");
      expect(updatedTarget).toContain("func FormatReceipt(code string, at time.Time) (string, error)");
      expect(updatedTarget).toContain("func existingHelper(x string) error");
    } finally {
      runtime.dispose();
    }
  });

  it("moves standalone function into a brand new same-package file and cleans single-import block cleanly", async () => {
    const sourceSrc = [
      "// Package billing computes invoice totals.",
      "package billing",
      "",
      'import "fmt"',
      "",
      "// RenderTag formats an invoice label.",
      "func RenderTag(id int) string {",
      '\treturn fmt.Sprintf("INV-%d", id)',
      "}",
      "",
      "func BaseFee(amount int) int {",
      "\treturn amount / 10",
      "}",
      "",
    ].join("\n");

    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/demo\n\ngo 1.22\n",
      "internal/billing/engine.go": sourceSrc,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      const planRes = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|internal/billing/engine.go|function|RenderTag",
        targetPath: "internal/billing/labels.go",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;
      expect(planRes.value.targetExisted).toBe(false);
      expect(planRes.value.expectedFileFingerprints["internal/billing/labels.go"]).toBeNull();
      expect(planRes.value.fileChanges.map((c) => `${c.file}:${c.action}`)).toEqual([
        "internal/billing/engine.go:modify",
        "internal/billing/labels.go:create",
      ]);
      expect(fs.existsSync(path.join(dir, "internal/billing/labels.go"))).toBe(false);

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan: planRes.value });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);

      const updatedSource = readRel(dir, "internal/billing/engine.go");
      expect(updatedSource).toContain("// Package billing computes invoice totals.\npackage billing");
      expect(updatedSource).not.toContain('import "fmt"');
      expect(updatedSource).not.toContain("RenderTag");
      expect(updatedSource).toContain("func BaseFee(amount int) int");

      const createdTarget = readRel(dir, "internal/billing/labels.go");
      expect(createdTarget).toBe(
        [
          "package billing",
          "",
          'import "fmt"',
          "",
          "// RenderTag formats an invoice label.",
          "func RenderTag(id int) string {",
          '\treturn fmt.Sprintf("INV-%d", id)',
          "}",
          "",
        ].join("\n"),
      );
    } finally {
      runtime.dispose();
    }
  });

  it("rejects cross-package moves, test/non-test mismatches, and incompatible or unresolved build tags", async () => {
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/guards\n\ngo 1.22\n",
      "pkg/a/a.go": "package a\n\nfunc Helper() int { return 1 }\n",
      "pkg/a/a_test.go": "package a_test\n\nfunc TestX() {}\n",
      "pkg/a/linux_only.go": "//go:build linux\n\npackage a\n\nfunc LinuxHelper() int { return 2 }\n",
      "pkg/a/ignored.go": "//go:build ignore\n\npackage a\n\nfunc Ignored() int { return 3 }\n",
      "pkg/b/b.go": "package b\n\nfunc Other() int { return 4 }\n",
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      const expectMoveFail = async (
        workspaceRoot: string,
        symbolId: string,
        targetPath: string,
        expectedCode: string,
      ) => {
        const res = await provider.planMoveSymbol({ workspaceRoot, symbolId, targetPath });
        expect(res.ok, `expected ${expectedCode} for ${symbolId} -> ${targetPath}`).toBe(false);
        if (!res.ok) expect(res.error.code).toBe(expectedCode);
      };

      const helperId = "sym:v1|pkg/a/a.go|function|Helper";
      // Cross-package directory
      await expectMoveFail(dir, helperId, "pkg/b/moved.go", "INVALID_TARGET_PATH");
      // Same directory but production -> test file
      await expectMoveFail(dir, helperId, "pkg/a/a_test.go", "INVALID_TARGET_PATH");
      // Same source and target
      await expectMoveFail(dir, helperId, "pkg/a/a.go", "SAME_SOURCE_AND_TARGET");
      // Outside workspace
      await expectMoveFail(dir, helperId, "../outside.go", "TARGET_OUTSIDE_WORKSPACE");
      // Incompatible build tags: unconstrained -> //go:build linux
      await expectMoveFail(dir, helperId, "pkg/a/linux_only.go", "POSITION_SENSITIVE_SEMANTICS_BLOCKED");
      // Incompatible build tags: //go:build linux -> unconstrained existing or new
      await expectMoveFail(
        dir,
        "sym:v1|pkg/a/linux_only.go|function|LinuxHelper",
        "pkg/a/a.go",
        "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      );
      await expectMoveFail(
        dir,
        "sym:v1|pkg/a/linux_only.go|function|LinuxHelper",
        "pkg/a/brand_new.go",
        "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      );
      // Incompatible filename OS suffix: unconstrained -> _linux.go or _windows.go
      await expectMoveFail(dir, helperId, "pkg/a/new_linux.go", "POSITION_SENSITIVE_SEMANTICS_BLOCKED");
      await expectMoveFail(dir, helperId, "pkg/a/new_windows.go", "POSITION_SENSITIVE_SEMANTICS_BLOCKED");
      // Target excluded by //go:build ignore
      await expectMoveFail(dir, helperId, "pkg/a/ignored.go", "POSITION_SENSITIVE_SEMANTICS_BLOCKED");

      // Same-directory test package mismatch (`package a` vs `package a_test`)
      const testMismatchDir = createTempGoWorkspace({
        "go.mod": "module example.com/tm\n\ngo 1.22\n",
        "pkg/a/internal_test.go": "package a\n\nfunc testHelper() int { return 1 }\n",
        "pkg/a/external_test.go": "package a_test\n\nfunc otherTest() {}\n",
      });
      await expectMoveFail(
        testMismatchDir,
        "sym:v1|pkg/a/internal_test.go|function|testHelper",
        "pkg/a/external_test.go",
        "INVALID_TARGET_PATH",
      );

      // Unresolved build condition blocks fail-closed
      const unresolvedDir = createTempGoWorkspace({
        "go.mod": "module example.com/unres\n\ngo 1.22\n",
        "pkg/u/u.go": "package u\n\nfunc Helper() int { return 1 }\n",
        "pkg/u/bad.go": "//go:build (((\n\npackage u\n\nfunc Bad() {}\n",
      });
      const unres = await provider.planMoveSymbol({
        workspaceRoot: unresolvedDir,
        symbolId: "sym:v1|pkg/u/u.go|function|Helper",
        targetPath: "pkg/u/target.go",
      });
      expect(unres.ok).toBe(false);
      if (!unres.ok) {
        expect(unres.error.code).toBe("UNSAFE_REFERENCE_PATTERN");
        expect(unres.error.message).toContain("BUILD_CONTEXT_UNRESOLVED");
      }
    } finally {
      runtime.dispose();
    }
  });

  it("rejects target symbol/import conflicts, init()/var initialization order risks, methods/non-functions, reflect, cgo, and dot-imports", async () => {
    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      const expectMoveFail = async (
        workspaceRoot: string,
        symbolId: string,
        targetPath: string,
        expectedCode: string,
      ) => {
        const res = await provider.planMoveSymbol({ workspaceRoot, symbolId, targetPath });
        expect(res.ok, `expected ${expectedCode} for ${symbolId} -> ${targetPath}`).toBe(false);
        if (!res.ok) expect(res.error.code).toBe(expectedCode);
      };

      // Target conflicts: same symbol name, import alias collision, import shadowing package symbol
      const conflictDir = createTempGoWorkspace({
        "go.mod": "module example.com/conf\n\ngo 1.22\n",
        "pkg/c/src.go": [
          "package c",
          'import util "fmt"',
          "func helperVal() int { return 1 }",
          'func Dup() string { return util.Sprint(helperVal()) }',
          'func UsesFmt() string { return util.Sprint(1) }',
          'func UsesPkgHelper() int { return helperVal() }',
          "",
        ].join("\n"),
        "pkg/c/same_name.go": "package c\n\nfunc Dup() string { return \"x\" }\n",
        "pkg/c/alias_clash.go": 'package c\nimport util "strings"\nfunc X() string { return util.ToUpper("a") }\n',
        "pkg/c/shadow_pkg.go": 'package c\nimport helperVal "strings"\nfunc Y() string { return helperVal.ToUpper("a") }\n',
      });
      await expectMoveFail(conflictDir, "sym:v1|pkg/c/src.go|function|Dup", "pkg/c/same_name.go", "TARGET_SYMBOL_CONFLICT");
      await expectMoveFail(conflictDir, "sym:v1|pkg/c/src.go|function|UsesFmt", "pkg/c/alias_clash.go", "TARGET_SYMBOL_CONFLICT");
      await expectMoveFail(conflictDir, "sym:v1|pkg/c/src.go|function|UsesPkgHelper", "pkg/c/shadow_pkg.go", "TARGET_SYMBOL_CONFLICT");

      // init() in package or moving init() itself
      const initDir = createTempGoWorkspace({
        "go.mod": "module example.com/initpkg\n\ngo 1.22\n",
        "pkg/p/a.go": "package p\n\nfunc Helper() int { return 1 }\n",
        "pkg/p/b.go": "package p\n\nfunc init() {}\n",
      });
      await expectMoveFail(initDir, "sym:v1|pkg/p/b.go|function|init", "pkg/p/a.go", "TOP_LEVEL_SIDE_EFFECT_BLOCKED");
      await expectMoveFail(initDir, "sym:v1|pkg/p/a.go|function|Helper", "pkg/p/c.go", "TOP_LEVEL_SIDE_EFFECT_BLOCKED");

      // Package-level var initialization order risk (call expression)
      const varInitDir = createTempGoWorkspace({
        "go.mod": "module example.com/varinit\n\ngo 1.22\n",
        "pkg/v/a.go": "package v\n\nvar computed = Helper()\nfunc Helper() int { return 42 }\n",
      });
      await expectMoveFail(varInitDir, "sym:v1|pkg/v/a.go|function|Helper", "pkg/v/b.go", "TOP_LEVEL_SIDE_EFFECT_BLOCKED");

      // Blank import side-effect risk
      const blankImpDir = createTempGoWorkspace({
        "go.mod": "module example.com/blank\n\ngo 1.22\n",
        "pkg/bl/a.go": 'package bl\n\nimport _ "embed"\n\nfunc Helper() int { return 1 }\n',
      });
      await expectMoveFail(blankImpDir, "sym:v1|pkg/bl/a.go|function|Helper", "pkg/bl/b.go", "TOP_LEVEL_SIDE_EFFECT_BLOCKED");

      // Non-top-level-function kinds: method receiver, struct, const, var, main()
      const kindsDir = createTempGoWorkspace({
        "go.mod": "module example.com/kinds\n\ngo 1.22\n",
        "cmd/app/main.go": [
          "package main",
          "const Version = 1",
          "type Box struct { V int }",
          "func (b *Box) Read() int { return b.V }",
          "func main() {}",
          "",
        ].join("\n"),
      });
      await expectMoveFail(kindsDir, "sym:v1|cmd/app/main.go|method|Box.Read", "cmd/app/other.go", "UNSUPPORTED_SYMBOL_KIND");
      await expectMoveFail(kindsDir, "sym:v1|cmd/app/main.go|struct|Box", "cmd/app/other.go", "UNSUPPORTED_SYMBOL_KIND");
      await expectMoveFail(kindsDir, "sym:v1|cmd/app/main.go|constant|Version", "cmd/app/other.go", "UNSUPPORTED_SYMBOL_KIND");
      await expectMoveFail(kindsDir, "sym:v1|cmd/app/main.go|function|main", "cmd/app/other.go", "UNSUPPORTED_SYMBOL_KIND");

      // Reflect, cgo, dot-import, runtime.Caller
      const reflectDir = createTempGoWorkspace({
        "go.mod": "module example.com/ref\n\ngo 1.22\n",
        "pkg/r/r.go": 'package r\nimport "reflect"\nfunc Inspect(v any) any { return reflect.TypeOf(v) }\n',
      });
      await expectMoveFail(reflectDir, "sym:v1|pkg/r/r.go|function|Inspect", "pkg/r/t.go", "UNSAFE_DYNAMIC_USAGE");

      const cgoDir = createTempGoWorkspace({
        "go.mod": "module example.com/cgo\n\ngo 1.22\n",
        "pkg/cg/cg.go": 'package cg\nimport "C"\nfunc Helper() int { return 1 }\n',
      });
      await expectMoveFail(cgoDir, "sym:v1|pkg/cg/cg.go|function|Helper", "pkg/cg/t.go", "UNSAFE_DYNAMIC_USAGE");

      const dotDir = createTempGoWorkspace({
        "go.mod": "module example.com/dot\n\ngo 1.22\n",
        "pkg/dt/dt.go": 'package dt\nimport . "fmt"\nfunc Helper() string { return Sprint(1) }\n',
      });
      await expectMoveFail(dotDir, "sym:v1|pkg/dt/dt.go|function|Helper", "pkg/dt/t.go", "UNSAFE_REFERENCE_PATTERN");

      const callerDir = createTempGoWorkspace({
        "go.mod": "module example.com/rt\n\ngo 1.22\n",
        "pkg/rt/rt.go": 'package rt\nimport "runtime"\nfunc Where() int { _, _, line, _ := runtime.Caller(0); return line }\n',
      });
      await expectMoveFail(callerDir, "sym:v1|pkg/rt/rt.go|function|Where", "pkg/rt/t.go", "POSITION_SENSITIVE_SEMANTICS_BLOCKED");
    } finally {
      runtime.dispose();
    }
  });

  it("rolls back modified source and deletes newly created target file on write failure or post-write syntax failure", async () => {
    const srcContent = "package core\n\nfunc Helper() int { return 7 }\n\nfunc Keep() int { return 1 }\n";
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/rb\n\ngo 1.22\n",
      "pkg/core/a.go": srcContent,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });
      const planRes = await provider.planMoveSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|pkg/core/a.go|function|Helper",
        targetPath: "pkg/core/b.go",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;
      const plan = planRes.value;

      // Case 1: Tampered fingerprint rejected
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

      // Case 2: Write failure on 2nd file rolls back 1st file completely
      let writes = 0;
      const failOnSecondWriter: RefactoringFileWriter = {
        writeFile(wp: WorkspacePath, content: string) {
          writes += 1;
          if (writes === 2) return err({ code: "DISK_FULL", message: "simulated disk write failure" });
          const res = defaultWorkspaceFileWriter.writeFile(boundary, wp, content);
          return res.ok ? ok(undefined) : err({ code: res.error.code, message: res.error.message });
        },
      };
      const writeFail = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan,
        fileWriter: failOnSecondWriter,
      });
      expect(writeFail.ok).toBe(false);
      if (!writeFail.ok) expect(writeFail.error.code).toBe("FS_WRITE_FAILED");
      expect(readRel(dir, "pkg/core/a.go")).toBe(srcContent);
      expect(fs.existsSync(path.join(dir, "pkg/core/b.go"))).toBe(false);

      // Case 3: Post-write syntax corruption restores source AND deletes created target file
      let corruptOnce = true;
      const corruptWriter: RefactoringFileWriter = {
        writeFile(wp: WorkspacePath, content: string) {
          const payload = corruptOnce && wp === "pkg/core/b.go" ? "package core\nfunc Broken( {\n" : content;
          if (wp === "pkg/core/b.go") corruptOnce = false;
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
      expect(computeContentFingerprint(readRel(dir, "pkg/core/a.go"))).toBe(
        computeContentFingerprint(srcContent),
      );
      expect(fs.existsSync(path.join(dir, "pkg/core/b.go"))).toBe(false);
    } finally {
      runtime.dispose();
    }
  });
});
