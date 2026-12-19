import { describe, expect, it } from "vitest";
import {
  GO_BUILD_SELECTION_RULE_VERSION,
  formatGoBuildSelectionFingerprint,
  normalizeGoBuildConditions,
  parseGoBuildHeader,
  selectGoBuildFiles,
} from "../../../src/languages/go/public.js";
import type { GoBuildConditions, GoBuildSelection } from "../../../src/languages/go/public.js";
import {
  parseGoBuildTagExpression,
  parseGoLegacyBuildLines,
} from "../../../src/languages/go/runtime/buildTagExpression.js";
import type { ScannedGoFile } from "../../../src/languages/go/runtime/goFileScanner.js";
import type { ProjectRootPath } from "../../../src/shared/languageId.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function scanned(workspacePath: string, content: string): ScannedGoFile {
  const slash = workspacePath.lastIndexOf("/");
  return {
    workspacePath: workspacePath as WorkspacePath,
    absolutePath: `/virtual/${workspacePath}`,
    content,
    isTestFile: workspacePath.endsWith("_test.go"),
    packageDir: (slash > 0 ? workspacePath.slice(0, slash) : ".") as ProjectRootPath,
  };
}

function conditions(overrides: Partial<GoBuildConditions> = {}): GoBuildConditions {
  return { goos: "linux", goarch: "amd64", tags: [], cgoEnabled: true, ...overrides };
}

function select(
  files: readonly ScannedGoFile[],
  cond: GoBuildConditions = conditions(),
  goVersion: string | null = "1.21",
): GoBuildSelection {
  return selectGoBuildFiles(files, cond, goVersion);
}

function included(selection: GoBuildSelection): readonly string[] {
  return selection.includedFiles.map((file) => file.workspacePath);
}

function decisionOf(selection: GoBuildSelection, workspacePath: string) {
  const decision = selection.decisions.find((item) => item.workspacePath === workspacePath);
  if (decision === undefined) throw new Error(`missing decision for ${workspacePath}`);
  return decision;
}

const IGNORED = scanned("lib/ignored.go", "//go:build ignore\n\npackage lib\n\nfunc Ignored() int { return 0 }\n");
const PLAIN = scanned("lib/lib.go", "package lib\n\nfunc Value() int { return 1 }\n");

describe("Go build-participation selection (Tier 0, no toolchain)", () => {
  it("excludes //go:build ignore by default and includes it only when the tag is explicitly enabled", () => {
    expect(included(select([IGNORED, PLAIN]))).toEqual(["lib/lib.go"]);
    expect(decisionOf(select([IGNORED, PLAIN]), "lib/ignored.go").reason).toBe(
      "constraint_unsatisfied",
    );

    const withTag = select([IGNORED, PLAIN], conditions({ tags: ["ignore"] }));
    expect(included(withTag)).toEqual(["lib/ignored.go", "lib/lib.go"]);
    expect(decisionOf(withTag, "lib/ignored.go").reason).toBe("constraint_satisfied");
  });

  it("never treats an ordinary comment or a late directive as a build constraint", () => {
    const proseComment = scanned(
      "lib/prose.go",
      "// This package must ignore nothing; do not add //go:build ignore here.\n\npackage lib\n\nfunc Kept() int { return 1 }\n",
    );
    const stringLiteral = scanned(
      "lib/literal.go",
      'package lib\n\nconst Directive = "//go:build ignore"\n\nfunc AlsoKept() int { return 2 }\n',
    );
    const lateDirective = scanned(
      "lib/late.go",
      "package lib\n\n//go:build ignore\n\nfunc LateKept() int { return 3 }\n",
    );
    const selection = select([proseComment, stringLiteral, lateDirective]);
    expect(included(selection)).toEqual([
      "lib/prose.go",
      "lib/literal.go",
      "lib/late.go",
    ]);
    expect(selection.unresolvedConditions).toEqual([]);
  });

  it("resolves mutually exclusive and disjunctive conditions exactly", () => {
    const both = scanned("lib/both.go", "//go:build linux && windows\n\npackage lib\n");
    const either = scanned("lib/either.go", "//go:build linux || windows\n\npackage lib\n");
    const neither = scanned("lib/neither.go", "//go:build !linux && !windows\n\npackage lib\n");
    const files = [both, either, neither];

    expect(included(select(files, conditions({ goos: "linux" })))).toEqual(["lib/either.go"]);
    expect(included(select(files, conditions({ goos: "windows" })))).toEqual(["lib/either.go"]);
    expect(included(select(files, conditions({ goos: "darwin" })))).toEqual(["lib/neither.go"]);
    expect(select(files, conditions({ goos: "darwin" })).unresolvedConditions).toEqual([]);
  });

  it("applies platform file-name suffixes and strips a trailing _test segment", () => {
    const files = [
      scanned("lib/x_windows.go", "package lib\n"),
      scanned("lib/x_linux_amd64.go", "package lib\n"),
      scanned("lib/x_linux_arm64.go", "package lib\n"),
      scanned("lib/x_test.go", "package lib\n"),
      scanned("lib/x_windows_test.go", "package lib\n"),
      scanned("lib/some_helper.go", "package lib\n"),
    ];
    expect(included(select(files, conditions({ goos: "linux", goarch: "amd64" })))).toEqual([
      "lib/x_linux_amd64.go",
      "lib/x_test.go",
      "lib/some_helper.go",
    ]);
    expect(included(select(files, conditions({ goos: "windows", goarch: "amd64" })))).toEqual([
      "lib/x_windows.go",
      "lib/x_test.go",
      "lib/x_windows_test.go",
      "lib/some_helper.go",
    ]);
  });

  it("marks test files with the test role without excluding them", () => {
    const inPackageTest = scanned("lib/lib_test.go", "package lib\n");
    const externalTest = scanned("lib/ext_test.go", "package lib_test\n");
    const selection = select([PLAIN, inPackageTest, externalTest]);
    expect(decisionOf(selection, "lib/lib_test.go").role).toBe("test");
    expect(decisionOf(selection, "lib/ext_test.go").role).toBe("test");
    expect(decisionOf(selection, "lib/lib.go").role).toBe("source");
    expect(included(selection)).toEqual(["lib/lib.go", "lib/lib_test.go", "lib/ext_test.go"]);
  });

  it("evaluates legacy // +build lines with OR-of-AND semantics", () => {
    const legacyAnd = scanned("lib/legacy_and.go", "// +build linux,amd64\n\npackage lib\n");
    const legacyOr = scanned("lib/legacy_or.go", "// +build linux windows\n\npackage lib\n");
    const legacyNot = scanned("lib/legacy_not.go", "// +build !linux\n\npackage lib\n");
    const files = [legacyAnd, legacyOr, legacyNot];

    expect(included(select(files, conditions({ goos: "linux", goarch: "amd64" })))).toEqual([
      "lib/legacy_and.go",
      "lib/legacy_or.go",
    ]);
    expect(included(select(files, conditions({ goos: "linux", goarch: "arm64" })))).toEqual([
      "lib/legacy_or.go",
    ]);
    expect(included(select(files, conditions({ goos: "windows", goarch: "amd64" })))).toEqual([
      "lib/legacy_or.go",
      "lib/legacy_not.go",
    ]);
  });

  it("keeps internal packages in the effective build set", () => {
    const internalFile = scanned("internal/billing/engine.go", "package billing\n\nfunc Engine() int { return 1 }\n");
    const selection = select([internalFile]);
    expect(included(selection)).toEqual(["internal/billing/engine.go"]);
    expect(decisionOf(selection, "internal/billing/engine.go").reason).toBe("unconstrained");
  });

  it("decides cgo, compiler and release tags from explicit conditions", () => {
    const cgo = scanned("lib/cgo.go", "//go:build cgo\n\npackage lib\n");
    const gccgo = scanned("lib/gccgo.go", "//go:build gccgo\n\npackage lib\n");
    const release = scanned("lib/release.go", "//go:build go1.21\n\npackage lib\n");
    const future = scanned("lib/future.go", "//go:build go1.30\n\npackage lib\n");
    const files = [cgo, gccgo, release, future];

    expect(included(select(files))).toEqual(["lib/cgo.go", "lib/release.go"]);
    expect(included(select(files, conditions({ cgoEnabled: false })))).toEqual(["lib/release.go"]);
  });

  it("reports a limitation and keeps the file when participation is not statically confirmable", () => {
    const unparseable = scanned("lib/unparseable.go", "//go:build linux/amd64\n\npackage lib\n");
    const disagree = scanned(
      "lib/disagree.go",
      "//go:build linux\n// +build windows\n\npackage lib\n",
    );
    const noBlankLine = scanned("lib/noblank.go", "//go:build linux\npackage lib\n");
    const duplicated = scanned("lib/dup.go", "//go:build linux\n//go:build windows\n\npackage lib\n");
    const unknownRelease = scanned("lib/rel.go", "//go:build go1.20\n\npackage lib\n");
    const selection = select(
      [unparseable, disagree, noBlankLine, duplicated, unknownRelease],
      conditions(),
      null,
    );

    expect(selection.unresolvedPaths).toEqual([
      "lib/unparseable.go",
      "lib/disagree.go",
      "lib/noblank.go",
      "lib/dup.go",
      "lib/rel.go",
    ]);
    expect(included(selection)).toHaveLength(5);
    expect(decisionOf(selection, "lib/unparseable.go").reason).toBe("unresolved");
    expect(decisionOf(selection, "lib/unparseable.go").unresolvedReasons).toContain(
      "unparseable //go:build expression 'linux/amd64'",
    );
    expect(decisionOf(selection, "lib/disagree.go").unresolvedReasons).toContain(
      "//go:build and // +build constraints disagree",
    );
    expect(decisionOf(selection, "lib/noblank.go").unresolvedReasons).toContain(
      "build constraints are not separated from the package clause by a blank line",
    );
    expect(selection.unresolvedConditions.length).toBeGreaterThanOrEqual(5);
  });

  it("treats an unmappable host condition as unknown instead of guessing a platform", () => {
    const linuxOnly = scanned("lib/linux_only.go", "//go:build linux\n\npackage lib\n");
    const selection = select([linuxOnly], conditions({ goos: "unknown", goarch: "unknown" }));
    expect(selection.unresolvedPaths).toEqual(["lib/linux_only.go"]);
    expect(included(selection)).toEqual(["lib/linux_only.go"]);
  });

  it("parses only the leading comment run as a header", () => {
    expect(parseGoBuildHeader("//go:build ignore\n\npackage lib\n")).toEqual({
      modernExpression: "ignore",
      legacyExpressions: [],
      malformed: [],
    });
    expect(parseGoBuildHeader("package lib\n")).toEqual({
      modernExpression: null,
      legacyExpressions: [],
      malformed: [],
    });
    expect(parseGoBuildHeader("//go:build a\n//go:build b\n\npackage lib\n").malformed).toEqual([
      "more than one //go:build line in the file header",
    ]);
    expect(parseGoBuildHeader("//go:build a\npackage lib\n").malformed).toEqual([
      "build constraints are not separated from the package clause by a blank line",
    ]);
    expect(parseGoBuildHeader("//go:buildignore\n\npackage lib\n").modernExpression).toBeNull();
  });

  it("rejects expressions it cannot parse instead of guessing", () => {
    expect(parseGoBuildTagExpression("linux && !windows")).not.toBeNull();
    expect(parseGoBuildTagExpression("")).toBeNull();
    expect(parseGoBuildTagExpression("linux &&")).toBeNull();
    expect(parseGoBuildTagExpression("(linux || windows")).toBeNull();
    expect(parseGoBuildTagExpression("linux | windows")).toBeNull();
    expect(parseGoLegacyBuildLines(["linux,amd64"])).not.toBeNull();
    expect(parseGoLegacyBuildLines([])).toBeNull();
    expect(parseGoLegacyBuildLines(["linux,"])).toBeNull();
  });

  it("folds the selection rule version and normalized conditions into the fingerprint", () => {
    const base = normalizeGoBuildConditions({ goos: "linux", goarch: "amd64", tags: ["b", "a", "a"] });
    expect(base.tags).toEqual(["a", "b"]);
    const fingerprint = formatGoBuildSelectionFingerprint(base);
    expect(fingerprint).toContain(`rule=${GO_BUILD_SELECTION_RULE_VERSION}`);
    expect(fingerprint).toContain("goos=linux");
    expect(fingerprint).toContain("tags=a,b");
    expect(
      formatGoBuildSelectionFingerprint(normalizeGoBuildConditions({ goos: "windows", goarch: "amd64" })),
    ).not.toBe(fingerprint);
    expect(
      formatGoBuildSelectionFingerprint(
        normalizeGoBuildConditions({ goos: "linux", goarch: "amd64", tags: ["a", "b"] }),
      ),
    ).toBe(fingerprint);
    expect(select([PLAIN]).fingerprint).toBe(
      formatGoBuildSelectionFingerprint(normalizeGoBuildConditions({ goos: "linux", goarch: "amd64" })),
    );
  });
});
