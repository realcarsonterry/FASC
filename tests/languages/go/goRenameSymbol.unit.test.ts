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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-go-rename-unit-"));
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

describe("Go native semantic renameSymbol (unit)", () => {
  it("plans read-only multi-file intra-package rename with shadowing, UTF-8 comments, CRLF, and inactive build-tag protection", async () => {
    const engineSrc = [
      "package billing",
      "",
      "// 中文注释：computeFee 不应在注释中被替换",
      "func computeFee(amount int) int {",
      "\treturn amount + 10",
      "}",
      "",
      "func useShadowing(computeFee int) int {",
      "\treturn computeFee + 1",
      "}",
      "",
      "func useLocalRebind(x int) int {",
      "\ta := computeFee(x)",
      "\tcomputeFee := computeFee(a)",
      "\tif computeFee := 5; computeFee > 0 {",
      "\t\ta += computeFee",
      "\t}",
      "\tfor _, computeFee := range []int{1, 2} {",
      "\t\ta += computeFee",
      "\t}",
      '\tlabel := "computeFee"',
      "\t_ = label",
      "\treturn a + computeFee",
      "}",
      "",
    ].join("\r\n");

    const helperSrc = [
      "package billing",
      "",
      "type feeBox struct { computeFee int }",
      "",
      "func runHelper(v int) int {",
      "\tbox := feeBox{computeFee: computeFee(v)}",
      "\treturn box.computeFee",
      "}",
      "",
    ].join("\n");

    const testSrc = [
      "package billing",
      "",
      "func checkFee() int {",
      "\treturn computeFee(42)",
      "}",
      "",
    ].join("\n");

    const ignoredSrc = [
      "//go:build ignore",
      "",
      "package billing",
      "",
      "func ignoredCaller() int { return computeFee(1) }",
      "",
    ].join("\n");

    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/demo\n\ngo 1.22\n",
      "internal/billing/engine.go": engineSrc,
      "internal/billing/helper.go": helperSrc,
      "internal/billing/engine_test.go": testSrc,
      "internal/billing/ignored.go": ignoredSrc,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });
      const planRes = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|internal/billing/engine.go|function|computeFee",
        newName: "calcFee",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;

      const plan = planRes.value;
      // Pure read-only: files untouched on disk
      expect(readRel(dir, "internal/billing/engine.go")).toBe(engineSrc);
      expect(plan.affectsPublicApi).toBe(false);
      expect(plan.newSymbolId).toBe("sym:v1|internal/billing/engine.go|function|calcFee");
      expect(plan.fileChanges.map((c) => c.file)).toEqual([
        "internal/billing/engine.go",
        "internal/billing/engine_test.go",
        "internal/billing/helper.go",
      ]);

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      if (!applied.ok) return;
      expect(applied.value.operation).toBe("renameSymbol");
      expect(applied.value.syntaxVerified).toBe(true);

      const updatedEngine = readRel(dir, "internal/billing/engine.go");
      // CRLF preserved
      expect(updatedEngine.includes("\r\n")).toBe(true);
      // Comment and string literal untouched
      expect(updatedEngine).toContain("// 中文注释：computeFee 不应在注释中被替换");
      expect(updatedEngine).toContain('label := "computeFee"');
      // Declaration & unshadowed calls renamed
      expect(updatedEngine).toContain("func calcFee(amount int) int {");
      expect(updatedEngine).toContain("a := calcFee(x)");
      expect(updatedEngine).toContain("computeFee := calcFee(a)");
      // Shadowed parameter, local var, if-init, range-var untouched
      expect(updatedEngine).toContain("func useShadowing(computeFee int) int {\r\n\treturn computeFee + 1");
      expect(updatedEngine).toContain("if computeFee := 5; computeFee > 0");
      expect(updatedEngine).toContain("for _, computeFee := range []int{1, 2}");
      expect(updatedEngine).toContain("return a + computeFee");

      const updatedHelper = readRel(dir, "internal/billing/helper.go");
      // Struct field declaration, struct literal key, and selector field untouched; value call renamed
      expect(updatedHelper).toContain("type feeBox struct { computeFee int }");
      expect(updatedHelper).toContain("box := feeBox{computeFee: calcFee(v)}");
      expect(updatedHelper).toContain("return box.computeFee");

      expect(readRel(dir, "internal/billing/engine_test.go")).toContain("return calcFee(42)");
      // Inactive //go:build ignore file completely untouched
      expect(readRel(dir, "internal/billing/ignored.go")).toBe(ignoredSrc);
    } finally {
      runtime.dispose();
    }
  });

  it("distinguishes receivers for same-named methods and handles method expressions, range, and type switch", async () => {
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/methods\n\ngo 1.22\n",
      "pkg/plan/plan.go": [
        "package plan",
        "",
        "type Alpha struct { Base int }",
        "func NewAlpha() *Alpha { return &Alpha{Base: 5} }",
        "func (a *Alpha) score(x int) int { return a.Base + x }",
        "func (a *Alpha) double(x int) int { return a.score(x) * 2 }",
        "",
        "type Beta struct { Factor int }",
        "func (b *Beta) score(x int) int { return b.Factor * x }",
        "",
        "type Holder struct { alpha *Alpha; beta *Beta }",
        "",
        "func run(a *Alpha, b *Beta, items []*Alpha, raw any) int {",
        "\tlocalA := &Alpha{Base: 1}",
        "\tlocalB := &Beta{Factor: 2}",
        "\tmadeA := new(Alpha)",
        "\th := Holder{alpha: NewAlpha(), beta: localB}",
        "\tfnA := (*Alpha).score",
        "\tfnB := (*Beta).score",
        "\ttotal := a.score(1) + localA.score(2) + madeA.score(3) + h.alpha.score(4) + NewAlpha().score(5)",
        "\ttotal += b.score(1) + localB.score(2) + h.beta.score(3) + fnA(a, 1) + fnB(b, 1)",
        "\tfor _, item := range items {",
        "\t\ttotal += item.score(1)",
        "\t}",
        "\tswitch v := raw.(type) {",
        "\tcase *Alpha:",
        "\t\ttotal += v.score(2)",
        "\tcase *Beta:",
        "\t\ttotal += v.score(2)",
        "\t}",
        "\treturn total",
        "}",
        "",
      ].join("\n"),
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });
      const planRes = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|pkg/plan/plan.go|method|Alpha.score",
        newName: "evaluate",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;
      expect(planRes.value.newSymbolId).toBe("sym:v1|pkg/plan/plan.go|method|Alpha.evaluate");

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan: planRes.value });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);
      const updated = readRel(dir, "pkg/plan/plan.go");

      // Alpha methods & calls renamed
      expect(updated).toContain("func (a *Alpha) evaluate(x int) int");
      expect(updated).toContain("a.evaluate(x) * 2");
      expect(updated).toContain("fnA := (*Alpha).evaluate");
      expect(updated).toContain(
        "a.evaluate(1) + localA.evaluate(2) + madeA.evaluate(3) + h.alpha.evaluate(4) + NewAlpha().evaluate(5)",
      );
      expect(updated).toContain("total += item.evaluate(1)");
      expect(updated).toContain("case *Alpha:\n\t\ttotal += v.evaluate(2)");

      // Beta methods & calls completely untouched
      expect(updated).toContain("func (b *Beta) score(x int) int");
      expect(updated).toContain("fnB := (*Beta).score");
      expect(updated).toContain("b.score(1) + localB.score(2) + h.beta.score(3)");
      expect(updated).toContain("case *Beta:\n\t\ttotal += v.score(2)");
    } finally {
      runtime.dispose();
    }
  });

  it("handles exported symbol rename with publicExportPolicy, pkg_test, import aliases, and shadowed consumer aliases", async () => {
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/shop\n\ngo 1.22\n",
      "pkg/tax/tax.go": [
        "package tax",
        "",
        "type Rate struct { Bps int }",
        "func (r *Rate) Apply(v int) int { return v * r.Bps }",
        "func Calculate(v int) int { return v + 5 }",
        "",
      ].join("\n"),
      "pkg/tax/tax_test.go": [
        "package tax_test",
        "",
        'import tx "example.com/shop/pkg/tax"',
        "",
        "func testTax() int {",
        "\tr := &tx.Rate{Bps: 2}",
        "\treturn tx.Calculate(r.Apply(10))",
        "}",
        "",
        "func testShadowedAlias() int {",
        "\ttype fake struct{ Calculate int }",
        "\ttx := fake{Calculate: 9}",
        "\treturn tx.Calculate",
        "}",
        "",
      ].join("\n"),
      "cmd/app/main.go": [
        "package main",
        "",
        'import "example.com/shop/pkg/tax"',
        "",
        "func main() { _ = tax.Calculate(1) }",
        "",
      ].join("\n"),
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      // Default policy ("block") blocks exported Public API rename
      const blocked = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|pkg/tax/tax.go|function|Calculate",
        newName: "Compute",
      });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.error.code).toBe("PUBLIC_API_RENAME_BLOCKED");

      // defer_to_gate allows planning and flags affectsPublicApi
      const deferred = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|pkg/tax/tax.go|function|Calculate",
        newName: "Compute",
        publicExportPolicy: "defer_to_gate",
      });
      expect(deferred.ok, JSON.stringify(deferred)).toBe(true);
      if (!deferred.ok) return;
      expect(deferred.value.affectsPublicApi).toBe(true);
      expect(deferred.value.publicApiEntryFilesAffected).toEqual(["pkg/tax/tax.go"]);

      const applied = await provider.applyTransformPlan({ workspaceRoot: dir, plan: deferred.value });
      expect(applied.ok, JSON.stringify(applied)).toBe(true);

      const updatedTest = readRel(dir, "pkg/tax/tax_test.go");
      expect(updatedTest).toContain("return tx.Compute(r.Apply(10))");
      // Shadowed local variable named `tx` must NOT be mistaken for import alias `tx`
      expect(updatedTest).toContain("return tx.Calculate");
      expect(readRel(dir, "cmd/app/main.go")).toContain("tax.Compute(1)");
    } finally {
      runtime.dispose();
    }
  });

  it("renames struct type updating method receivers and map-key constants without touching struct literal keys", async () => {
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/types\n\ngo 1.22\n",
      "pkg/data/data.go": [
        "package data",
        "",
        'const defaultKey = "k"',
        "type item struct { defaultKey string }",
        "func (i *item) label() string { return i.defaultKey }",
        "func makeMap() map[string]item {",
        "\treturn map[string]item{defaultKey: item{defaultKey: defaultKey}}",
        "}",
        "",
      ].join("\n"),
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      const renameType = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|pkg/data/data.go|struct|item",
        newName: "entry",
      });
      expect(renameType.ok, JSON.stringify(renameType)).toBe(true);
      if (!renameType.ok) return;
      const app1 = await provider.applyTransformPlan({ workspaceRoot: dir, plan: renameType.value });
      expect(app1.ok).toBe(true);
      const afterType = readRel(dir, "pkg/data/data.go");
      expect(afterType).toContain("type entry struct");
      expect(afterType).toContain("func (i *entry) label()");
      expect(afterType).toContain("map[string]entry{defaultKey: entry{defaultKey: defaultKey}}");

      const renameConst = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|pkg/data/data.go|constant|defaultKey",
        newName: "primaryKey",
      });
      expect(renameConst.ok, JSON.stringify(renameConst)).toBe(true);
      if (!renameConst.ok) return;
      const app2 = await provider.applyTransformPlan({ workspaceRoot: dir, plan: renameConst.value });
      expect(app2.ok).toBe(true);
      const afterConst = readRel(dir, "pkg/data/data.go");
      expect(afterConst).toContain('const primaryKey = "k"');
      // Map key and struct field value renamed; struct field declaration & struct literal key untouched!
      expect(afterConst).toContain("type entry struct { defaultKey string }");
      expect(afterConst).toContain("map[string]entry{primaryKey: entry{defaultKey: primaryKey}}");
    } finally {
      runtime.dispose();
    }
  });

  it("enforces fail-closed guards for moveSymbol, naming, and package/method/local conflicts", async () => {
    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      const expectFailCode = async (
        input: Parameters<typeof provider.planRenameSymbol>[0],
        expectedCode: string,
        expectedSubstr?: string,
      ) => {
        const res = await provider.planRenameSymbol(input);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(expectedCode);
          if (expectedSubstr !== undefined) expect(res.error.message).toContain(expectedSubstr);
        }
      };

      // moveSymbol rejects unsupported options (private closure) fail-closed
      const moveRes = await provider.planMoveSymbol({
        workspaceRoot: os.tmpdir(),
        symbolId: "sym:v1|a.go|function|foo",
        targetPath: "b.go",
        closure: { includePrivateDependencies: true, maxSymbols: 2 },
      });
      expect(moveRes.ok).toBe(false);
      if (!moveRes.ok) expect(moveRes.error.code).toBe("TRANSFORM_UNSUPPORTED");

      const conflictDir = createTempGoWorkspace({
        "go.mod": "module example.com/conf\n\ngo 1.22\n",
        "pkg/a/a.go": [
          "package a",
          'import "fmt"',
          "func helper() int { return 1 }",
          "func existing() int { return 2 }",
          "func init() {}",
          "func capture(taken int) int { _ = fmt.Sprint(taken); return helper() }",
          "type S struct { field int }",
          "func (s *S) run() int { return s.field }",
          "func (s *S) other() int { return 0 }",
          "",
        ].join("\n"),
      });

      const helperId = "sym:v1|pkg/a/a.go|function|helper";
      await expectFailCode({ workspaceRoot: conflictDir, symbolId: helperId, newName: "func" }, "INVALID_NEW_NAME");
      await expectFailCode({ workspaceRoot: conflictDir, symbolId: helperId, newName: "string" }, "INVALID_NEW_NAME");
      await expectFailCode({ workspaceRoot: conflictDir, symbolId: helperId, newName: "helper" }, "SAME_SYMBOL_NAME");
      await expectFailCode(
        { workspaceRoot: conflictDir, symbolId: "sym:v1|pkg/a/a.go|function|init", newName: "setup" },
        "UNSUPPORTED_SYMBOL_KIND",
      );
      await expectFailCode({ workspaceRoot: conflictDir, symbolId: helperId, newName: "existing" }, "SYMBOL_NAME_CONFLICT");
      await expectFailCode({ workspaceRoot: conflictDir, symbolId: helperId, newName: "fmt" }, "SYMBOL_NAME_CONFLICT");
      await expectFailCode({ workspaceRoot: conflictDir, symbolId: helperId, newName: "taken" }, "SYMBOL_NAME_CONFLICT");
      await expectFailCode(
        { workspaceRoot: conflictDir, symbolId: "sym:v1|pkg/a/a.go|method|S.run", newName: "other" },
        "SYMBOL_NAME_CONFLICT",
      );
      await expectFailCode(
        { workspaceRoot: conflictDir, symbolId: "sym:v1|pkg/a/a.go|method|S.run", newName: "field" },
        "SYMBOL_NAME_CONFLICT",
      );
    } finally {
      runtime.dispose();
    }
  });

  it("enforces fail-closed guards for unresolved build tags, unprovable receivers, interfaces, reflect, cgo, and dot-import", async () => {
    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });

      const expectFailCode = async (
        input: Parameters<typeof provider.planRenameSymbol>[0],
        expectedCode: string,
        expectedSubstr?: string,
      ) => {
        const res = await provider.planRenameSymbol(input);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(expectedCode);
          if (expectedSubstr !== undefined) expect(res.error.message).toContain(expectedSubstr);
        }
      };

      const unresolvedDir = createTempGoWorkspace({
        "go.mod": "module example.com/unres\n\ngo 1.22\n",
        "pkg/u/u.go": "package u\nfunc helper() int { return 1 }\n",
        "pkg/u/bad_tag.go": "//go:build (((\n\npackage u\nfunc other() int { return 2 }\n",
      });
      await expectFailCode(
        { workspaceRoot: unresolvedDir, symbolId: "sym:v1|pkg/u/u.go|function|helper", newName: "calc" },
        "UNSAFE_REFERENCE_PATTERN",
        "BUILD_CONTEXT_UNRESOLVED",
      );

      const unknownRecvDir = createTempGoWorkspace({
        "go.mod": "module example.com/unkrecv\n\ngo 1.22\n",
        "pkg/r/r.go": [
          "package r",
          "type Box struct{}",
          "func (b *Box) step() int { return 1 }",
          "func tricky(x interface{ step() int }) int { return x.step() }",
          "",
        ].join("\n"),
      });
      await expectFailCode(
        { workspaceRoot: unknownRecvDir, symbolId: "sym:v1|pkg/r/r.go|method|Box.step", newName: "next" },
        "UNSAFE_REFERENCE_PATTERN",
      );

      const ifaceDir = createTempGoWorkspace({
        "go.mod": "module example.com/iface\n\ngo 1.22\n",
        "pkg/i/i.go": [
          "package i",
          "type Runner interface { Execute() error }",
          "type Job struct{}",
          "func (j *Job) Execute() error { return nil }",
          "func (j *Job) String() string { return \"job\" }",
          "",
        ].join("\n"),
      });
      await expectFailCode(
        {
          workspaceRoot: ifaceDir,
          symbolId: "sym:v1|pkg/i/i.go|method|Job.Execute",
          newName: "Perform",
          publicExportPolicy: "defer_to_gate",
        },
        "UNSAFE_REFERENCE_PATTERN",
      );
      await expectFailCode(
        {
          workspaceRoot: ifaceDir,
          symbolId: "sym:v1|pkg/i/i.go|method|Job.String",
          newName: "Describe",
          publicExportPolicy: "defer_to_gate",
        },
        "UNSAFE_REFERENCE_PATTERN",
      );

      const reflectDir = createTempGoWorkspace({
        "go.mod": "module example.com/ref\n\ngo 1.22\n",
        "pkg/d/d.go": 'package d\nimport "reflect"\nfunc helper() any { return reflect.TypeOf(1) }\n',
      });
      await expectFailCode(
        { workspaceRoot: reflectDir, symbolId: "sym:v1|pkg/d/d.go|function|helper", newName: "calc" },
        "UNSAFE_DYNAMIC_USAGE",
      );

      const cgoDir = createTempGoWorkspace({
        "go.mod": "module example.com/cgo\n\ngo 1.22\n",
        "pkg/c/c.go": 'package c\nimport "C"\nfunc helper() int { return 1 }\n',
      });
      await expectFailCode(
        { workspaceRoot: cgoDir, symbolId: "sym:v1|pkg/c/c.go|function|helper", newName: "calc" },
        "UNSAFE_DYNAMIC_USAGE",
      );

      const dotDir = createTempGoWorkspace({
        "go.mod": "module example.com/dot\n\ngo 1.22\n",
        "pkg/x/x.go": 'package x\nimport . "fmt"\nfunc helper() string { return Sprint(1) }\n',
      });
      await expectFailCode(
        { workspaceRoot: dotDir, symbolId: "sym:v1|pkg/x/x.go|function|helper", newName: "calc" },
        "UNSAFE_REFERENCE_PATTERN",
      );
    } finally {
      runtime.dispose();
    }
  });

  it("rolls back all already-written files locally on write failure and post-write syntax error", async () => {
    const fileA = "package core\n\nfunc helper() int { return 7 }\n";
    const fileB = "package core\n\nfunc useHelper() int { return helper() + 1 }\n";
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/rb\n\ngo 1.22\n",
      "pkg/core/a.go": fileA,
      "pkg/core/b.go": fileB,
    });

    const runtime = createTreeSitterRuntime();
    try {
      const provider = createGoNativeTransformProvider(runtime, {
        buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
      });
      const planRes = await provider.planRenameSymbol({
        workspaceRoot: dir,
        symbolId: "sym:v1|pkg/core/a.go|function|helper",
        newName: "compute",
      });
      expect(planRes.ok, JSON.stringify(planRes)).toBe(true);
      if (!planRes.ok) return;
      const plan = planRes.value;

      // Case 1: Tampered plan fingerprint rejected before writing
      const tampered = await provider.applyTransformPlan({
        workspaceRoot: dir,
        plan: { ...plan, planFingerprint: "00000000" },
      });
      expect(tampered.ok).toBe(false);
      if (!tampered.ok) expect(tampered.error.code).toBe("STALE_PLAN_FINGERPRINT");

      // Case 2: Write failure on 2nd file rolls back 1st file completely
      const boundaryRes = createWorkspaceBoundary(dir);
      expect(boundaryRes.ok).toBe(true);
      if (!boundaryRes.ok) return;
      const boundary = boundaryRes.value;

      let writes = 0;
      const failOnSecondWriter: RefactoringFileWriter = {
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
        fileWriter: failOnSecondWriter,
      });
      expect(failWrite.ok).toBe(false);
      if (!failWrite.ok) expect(failWrite.error.code).toBe("FS_WRITE_FAILED");
      expect(readRel(dir, "pkg/core/a.go")).toBe(fileA);
      expect(readRel(dir, "pkg/core/b.go")).toBe(fileB);

      // Case 3: Post-write syntax corruption rolls back all files completely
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
        computeContentFingerprint(fileA),
      );
      expect(computeContentFingerprint(readRel(dir, "pkg/core/b.go"))).toBe(
        computeContentFingerprint(fileB),
      );
    } finally {
      runtime.dispose();
    }
  });
});
