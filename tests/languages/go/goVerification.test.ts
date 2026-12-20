import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GO_CAPABILITY_MATRIX,
  GO_LANGUAGE_ID,
  createGoLanguageAdapter,
  createGoVerificationSupport,
  createGoWorktreeDependencyProvider,
} from "../../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../../src/languages/go/public.js";
import type { CaptureUnifiedPublicApiInput } from "../../../src/languages/contracts/public.js";
import { parseGoVetOutput } from "../../../src/languages/go/verification/goVetParser.js";
import { computeDependencyGraphReport } from "../../../src/modules/analysis/domain/metrics.js";
import { createTreeSitterRuntime } from "../../../src/platform/treesitter/index.js";
import type { ProjectRootPath, ProjectUnitId } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempGoWorkspace(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-go-unit-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Go dual-granularity analysis, Public API normalization, and L2 verification", () => {
  it("models graphGranularity='package' without false intra-package cycles while catching true package cycles", () => {
    const a1 = "internal/a/a1.go" as WorkspacePath;
    const a2 = "internal/a/a2.go" as WorkspacePath;
    const b1 = "internal/b/b1.go" as WorkspacePath;
    const b2 = "internal/b/b2.go" as WorkspacePath;

    // 1. Intra-package mutual edge must produce 0 cycles
    const intraReport = computeDependencyGraphReport({
      graphGranularity: "package",
      nodes: [a1, a2],
      edges: [
        { from: a1, to: a2, kind: "runtime" },
        { from: a2, to: a1, kind: "runtime" },
      ],
      effectiveLinesByFile: new Map([
        [a1, 100],
        [a2, 40],
      ]),
    });
    expect(intraReport.graphGranularity).toBe("package");
    expect(intraReport.summary.cycleCount).toBe(0);
    expect(intraReport.summary.edgeCount).toBe(0);

    // 2. Cross-package cycle across disjoint files (a1 -> b2, b1 -> a2) MUST be caught as 1 package cycle
    const cycleReport = computeDependencyGraphReport({
      graphGranularity: "package",
      nodes: [a1, a2, b1, b2],
      edges: [
        { from: a1, to: b2, kind: "runtime" },
        { from: b1, to: a2, kind: "runtime" },
      ],
      effectiveLinesByFile: new Map([
        [a1, 80],
        [a2, 20],
        [b1, 70],
        [b2, 30],
      ]),
    });
    expect(cycleReport.summary.cycleCount).toBe(1);
    expect(cycleReport.cycles[0]?.packages).toEqual(["internal/a", "internal/b"]);
    expect(cycleReport.cycles[0]?.files).toEqual([a1, a2, b1, b2]);
    expect(cycleReport.summary.filesInCyclesCount).toBe(4);
    expect(cycleReport.summary.edgeCount).toBe(cycleReport.edges.length);
  });

  it("extracts Go symbols, escape hatches, unknowns (cgo/reflect/unsafe/unresolved), and noise-resistant Public API", async () => {
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/sample\n\ngo 1.22\n",
      "pkg/core/api.go": [
        "package core",
        'import "C"',
        'import "reflect"',
        'import "unsafe"',
        'import . "fmt"',
        'import "example.com/sample/pkg/missing"',
        "//nolint:errcheck",
        "type Box[T any] struct { Value T; hidden int }",
        "type Runner interface { Run(ctx string, payload any) error }",
        "func Greet(name string) (string, error) {",
        '  note := "//nolint:fake inside string"',
        "  _ = note",
        "  var p unsafe.Pointer",
        "  _ = p",
        "  _ = reflect.ValueOf(name).MethodByName(\"X\")",
        "  if err := helper(); err != nil {}",
        "  _ = helper()",
        "  return Sprintf(\"hi %s\", name), nil",
        "}",
        "func (b *Box[T]) Unwrap() T { return b.Value }",
        "func helper() error { return nil }",
      ].join("\n"),
      "pkg/core/api_test.go": "package core_test\nimport \"example.com/sample/pkg/core\"\nfunc testUse() { _, _ = core.Greet(\"a\") }\n",
    });

    const runtime = createTreeSitterRuntime();
    const adapter = createGoLanguageAdapter({ treeSitterRuntime: runtime });
    expect(adapter.capabilities.graphGranularity).toBe("package");
    expect(GO_CAPABILITY_MATRIX.capabilities.native_move_symbol.status).toBe("unsupported");

    const detected = await adapter.detector.detectProjects({ workspaceRootAbs: dir });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;
    expect(detected.value).toHaveLength(1);
    const unit = detected.value[0]!;
    expect(unit.ecosystem).toBe("go");
    expect(unit.graphGranularity).toBe("package");

    const sessionRes = await adapter.analysis.openSession({ workspaceRootAbs: dir, projectUnit: unit });
    expect(sessionRes.ok).toBe(true);
    if (!sessionRes.ok) return;
    const session = sessionRes.value;
    try {
      const factsRes = await session.extractProjectFacts();
      expect(factsRes.ok).toBe(true);
      if (!factsRes.ok) return;
      const facts = factsRes.value;
      expect(facts.graphGranularity).toBe("package");

      // Escape hatches: go_nolint (1, string ignored), go_any_interface (1 on payload any; [T any] NOT flagged), go_ignored_error (2), go_unsafe_pointer (1)
      const hatchKinds = facts.escapeHatches.map((h) => `${h.category}:${h.rawKind}`);
      expect(hatchKinds).toContain("linter_suppression:go_nolint");
      expect(hatchKinds.filter((k) => k === "linter_suppression:go_nolint")).toHaveLength(1);
      expect(hatchKinds).toContain("type_bypass:go_any_interface");
      expect(hatchKinds.filter((k) => k === "type_bypass:go_any_interface")).toHaveLength(1);
      expect(hatchKinds).toContain("swallowed_error:go_ignored_error");
      expect(hatchKinds).toContain("unsafe_cast:go_unsafe_pointer");

      // Unknowns: cgo, reflect, reflect.MethodByName, unsafe, dot import, unresolved internal package
      const rawUnks = new Set(facts.unknowns.map((u) => u.rawCategory));
      expect(rawUnks.has("go_cgo_import")).toBe(true);
      expect(rawUnks.has("go_reflect_usage")).toBe(true);
      expect(rawUnks.has("go_reflect_by_name")).toBe(true);
      expect(rawUnks.has("go_unsafe_import")).toBe(true);
      expect(rawUnks.has("go_dot_import")).toBe(true);
      expect(rawUnks.has("go_unresolved_internal_package")).toBe(true);

      // Symbols & references
      const symsRes = await session.listSymbols({ exportedOnly: true });
      expect(symsRes.ok).toBe(true);
      if (!symsRes.ok) return;
      const names = symsRes.value.map((s) => s.name);
      expect(names).toContain("Greet");
      expect(names).toContain("Box");
      expect(names).toContain("Runner");
      expect(names).toContain("Box.Unwrap");
      expect(names).not.toContain("helper");

      const greetSym = symsRes.value.find((s) => s.name === "Greet")!;
      const refsRes = await session.findReferences({ symbolId: greetSym.symbolId });
      expect(refsRes.ok).toBe(true);
      if (!refsRes.ok) return;
      expect(refsRes.value.references.some((r) => r.file === "pkg/core/api_test.go")).toBe(true);

      // Public API snapshot resistant to formatting/receiver-var rename
      const api1 = await session.capturePublicApi();
      expect(api1.ok).toBe(true);
      if (!api1.ok) return;
      expect(api1.value.exports.map((e) => e.name)).toContain("Greet");
      expect(api1.value.exports.map((e) => e.name)).toContain("Box.Unwrap");
      expect(api1.value.exports.map((e) => e.name)).not.toContain("helper");
    } finally {
      await session.dispose();
    }

    // Reformat whitespace/comments & rename receiver var -> Public API signature must stay identical!
    fs.writeFileSync(
      path.join(dir, "pkg/core/api.go"),
      [
        "package core",
        "type Box[T any] struct {",
        "  // exported field",
        "  Value   T",
        "  hidden  int",
        "}",
        "type Runner interface {",
        "  Run(c string, p any) error",
        "}",
        "func Greet(",
        "  n string,",
        ") (string, error) {",
        '  return n, nil',
        "}",
        "func (receiverRenamed *Box[T]) Unwrap() T { return receiverRenamed.Value }",
      ].join("\n"),
      "utf8",
    );
    const s2 = await adapter.analysis.openSession({ workspaceRootAbs: dir, projectUnit: unit });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;
    try {
      const api2 = await s2.value.capturePublicApi();
      expect(api2.ok).toBe(true);
      if (!api2.ok) return;
      const greetSig = api2.value.exports.find((e) => e.name === "Greet")?.signature;
      const unwrapSig = api2.value.exports.find((e) => e.name === "Box.Unwrap")?.signature;
      expect(greetSig).toBe("func Greet(string) (string, error)");
      expect(unwrapSig).toBe("func (*Box[T]) Unwrap() T");
    } finally {
      await s2.value.dispose();
    }
  });

  it("handles L2 go vet / go test availability, missing go TOOL_NOT_AVAILABLE, diagnostic path sanitization, and GOMODCACHE env passthrough", async () => {
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/vetdemo\n\ngo 1.22\n",
      "main.go": "package main\nfunc main() {}\n",
    });
    const unit = {
      projectId: "go:." as ProjectUnitId,
      language: GO_LANGUAGE_ID,
      ecosystem: "go" as const,
      displayName: "vetdemo",
      rootPath: "." as ProjectRootPath,
      configFiles: ["go.mod" as WorkspacePath],
      sourceRoots: ["." as ProjectRootPath],
      manifestPath: "go.mod" as WorkspacePath,
      graphGranularity: "package" as const,
    };

    // 1. Missing 'go' binary -> honest TOOLCHAIN_UNAVAILABLE / TOOL_NOT_AVAILABLE
    const missingRunner: GoProcessRunner = async () =>
      err({ code: "SPAWN_FAILED", message: "ENOENT go" });
    const missingSupport = createGoVerificationSupport({ processRunner: missingRunner });
    const probedMissing = await missingSupport.probeToolchain({
      projectRootAbs: dir,
      projectUnit: unit,
    });
    expect(probedMissing.typecheck.available).toBe(false);
    expect(probedMissing.projectTests.available).toBe(false);

    const vetMissing = await missingSupport.collectTypeDiagnostics({
      workspaceRootAbs: dir,
      projectRootAbs: dir,
      projectUnit: unit,
      timeoutMs: 5_000,
    });
    expect(vetMissing.ok).toBe(false);
    if (!vetMissing.ok) {
      expect(vetMissing.error.code).toBe("TOOLCHAIN_UNAVAILABLE");
      expect(vetMissing.error.causeCode).toBe("TOOL_NOT_AVAILABLE");
    }

    const testMissing = await missingSupport.resolveTestCommand({
      workspaceRootAbs: dir,
      projectRootAbs: dir,
      projectUnit: unit,
    });
    expect(testMissing.kind).toBe("skipped");
    if (testMissing.kind === "skipped") {
      expect(testMissing.reasonCode).toBe("TOOL_NOT_AVAILABLE");
    }

    // 2. Available 'go' binary -> parses go vet diagnostics + passes GOMODCACHE/GOPATH/GOCACHE/GOROOT
    const seenAllowedEnvKeys: (readonly string[] | undefined)[] = [];
    const okRunner: GoProcessRunner = async (req) => {
      seenAllowedEnvKeys.push(req.extraAllowedEnvKeys);
      if (req.args[0] === "version") {
        return ok({
          exitCode: 0,
          signal: null,
          stdout: "go version go1.22.5 linux/amd64\n",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          outputTruncated: false,
          timedOut: false,
          aborted: false,
          terminationReason: "completed",
          durationMs: 12,
        });
      }
      return ok({
        exitCode: 1,
        signal: null,
        stdout: "",
        stderr: `# example.com/vetdemo\n./main.go:2:14: fmt.Printf format %d has arg in ${dir}\n`,
        stdoutTruncated: false,
        stderrTruncated: false,
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        terminationReason: "completed",
        durationMs: 25,
      });
    };

    const support = createGoVerificationSupport({ processRunner: okRunner });
    const probed = await support.probeToolchain({ projectRootAbs: dir, projectUnit: unit });
    expect(probed.typecheck.available).toBe(true);
    expect(probed.typecheck.version).toBe("go1.22.5");
    expect(probed.projectTests.available).toBe(true);

    const vetRes = await support.collectTypeDiagnostics({
      workspaceRootAbs: dir,
      projectRootAbs: dir,
      projectUnit: unit,
      timeoutMs: 5_000,
    });
    expect(vetRes.ok).toBe(true);
    if (!vetRes.ok) return;
    expect(vetRes.value.summary.errorCount).toBe(1);
    expect(vetRes.value.diagnostics[0]?.file).toBe("main.go");
    expect(vetRes.value.diagnostics[0]?.message).not.toContain(dir);

    // Verify non-canonical alias roots (e.g. macOS /var vs /private/var or Windows 8.3 short paths) are also redacted
    const aliasDiagnostics = parseGoVetOutput(
      `./main.go:2:14: leaked in /var/folders/tmp/repo and C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\repo`,
      "/private/var/folders/tmp/repo",
      "/private/var/folders/tmp/repo",
      [
        { path: "/var/folders/tmp/repo", label: "<project>" },
        { path: "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\repo", label: "<workspace>" },
      ],
    );
    expect(aliasDiagnostics[0]?.message).not.toContain("/var/folders/tmp/repo");
    expect(aliasDiagnostics[0]?.message).not.toContain("RUNNER~1");

    const testCmd = await support.resolveTestCommand({
      workspaceRootAbs: dir,
      projectRootAbs: dir,
      projectUnit: unit,
    });
    expect(testCmd.kind).toBe("command");
    if (testCmd.kind === "command") {
      expect(testCmd.spec.extraAllowedEnvKeys).toEqual(["GOMODCACHE", "GOPATH", "GOCACHE", "GOROOT"]);
    }
    expect(seenAllowedEnvKeys.every((keys) => keys?.includes("GOMODCACHE") === true)).toBe(true);

    // 3. WorktreeDependencyProvider passes read-only GOMODCACHE/GOCACHE
    const depProvider = createGoWorktreeDependencyProvider({
      GOMODCACHE: "/ro/gomodcache",
      GOCACHE: "/ro/gocache",
      GOPATH: "/ro/gopath",
      GOROOT: "/ro/goroot",
    });
    const depRes = await depProvider.resolveDependencyContext({
      strategy: "readonly-fallback",
      canonicalRepoRootAbs: dir,
      projectUnit: unit,
    });
    expect(depRes.ok).toBe(true);
    if (!depRes.ok) return;
    expect(depRes.value.envOverrides["GOMODCACHE"]).toBe("/ro/gomodcache");
    expect(depRes.value.envOverrides["GOCACHE"]).toBe("/ro/gocache");
    expect(depRes.value.readonlyLookupRoots).toEqual(["/ro/gomodcache"]);
  });

  it("freezes the LOGICAL package scope, not the baseline file list: same-package moves into a new file stay comparable while deleting a baseline package fails closed", async () => {
    const dir = createTempGoWorkspace({
      "go.mod": "module example.com/frozen\n\ngo 1.21\n",
      "lib/a.go": "package lib\n\nfunc Foo() int { return 1 }\n",
    });
    const runtime = createTreeSitterRuntime();
    const adapter = createGoLanguageAdapter({ treeSitterRuntime: runtime });
    const detected = await adapter.detector.detectProjects({ workspaceRootAbs: dir });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;
    const unit = detected.value[0]!;

    const captureWith = async (input?: CaptureUnifiedPublicApiInput) => {
      const sessionRes = await adapter.analysis.openSession({ workspaceRootAbs: dir, projectUnit: unit });
      expect(sessionRes.ok).toBe(true);
      if (!sessionRes.ok) throw new Error("openSession failed");
      try {
        return await sessionRes.value.capturePublicApi(input);
      } finally {
        await sessionRes.value.dispose();
      }
    };

    const baseline = await captureWith();
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    expect(baseline.value.scope.mode).toBe("auto");
    expect(baseline.value.scope.logicalEntries).toEqual(["example.com/frozen/lib"]);
    expect(baseline.value.scope.entryFiles).toEqual(["lib/a.go"]);

    // Same-package move into a NEW file: the frozen logical scope must re-resolve the pack
    // default so the moved export stays visible (regression go-same-package-move, D-03).
    fs.writeFileSync(path.join(dir, "lib/b.go"), "package lib\n\nfunc Foo() int { return 1 }\n", "utf8");
    fs.writeFileSync(path.join(dir, "lib/a.go"), "package lib\n", "utf8");
    const moved = await captureWith({ frozenScope: baseline.value.scope });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.value.exports.map((e) => `${e.entryFile}::${e.name}`)).toEqual([
      "example.com/frozen/lib::Foo",
    ]);

    // Deleting the whole baseline package shrinks the frozen logical scope: fail closed.
    fs.rmSync(path.join(dir, "lib/a.go"));
    fs.rmSync(path.join(dir, "lib/b.go"));
    const removed = await captureWith({ frozenScope: baseline.value.scope });
    expect(removed.ok).toBe(false);
    if (removed.ok) return;
    expect(removed.error.causeCode).toBe("PUBLIC_API_SCOPE_ENTRY_REMOVED");

    // Explicit-entries freezes the declared file list: deleting a declared entry fails closed.
    fs.writeFileSync(path.join(dir, "lib/a.go"), "package lib\n\nfunc Foo() int { return 1 }\n", "utf8");
    const explicit = await captureWith({ entryFiles: ["lib/a.go" as WorkspacePath] });
    expect(explicit.ok).toBe(true);
    if (!explicit.ok) return;
    fs.rmSync(path.join(dir, "lib/a.go"));
    const explicitRemoved = await captureWith({ frozenScope: explicit.value.scope });
    expect(explicitRemoved.ok).toBe(false);
    if (explicitRemoved.ok) return;
    expect(explicitRemoved.error.causeCode).toBe("PUBLIC_API_SCOPE_ENTRY_REMOVED");
  });
});
