import { describe, expect, it } from "vitest";
import {
  EXECUTION_TIERS,
  GRAPH_GRANULARITIES,
  compareLanguageIds,
  compareProjectUnitIds,
  createLanguageId,
  createProjectRootPath,
  createProjectUnitId,
  formatProjectUnitId,
  isLanguageId,
  isPathInsideProjectRoot,
  isProjectRootPath,
  isProjectUnitId,
  joinProjectRelativePath,
  parseProjectUnitId,
} from "../../src/shared/languageId.js";
import { SYMBOL_KINDS, formatSymbolId, parseSymbolId } from "../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";

function mustWorkspacePath(raw: string) {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Unexpected invalid workspace path '${raw}': ${result.error.message}`);
  }
  return result.value;
}

describe("shared/languageId", () => {
  it("validates and orders branded LanguageId values", () => {
    const ts = createLanguageId("typescript");
    const py = createLanguageId("python");
    const cpp = createLanguageId("c-plus-plus-20");

    expect(ts.ok).toBe(true);
    expect(py.ok).toBe(true);
    expect(cpp.ok).toBe(true);
    if (!ts.ok || !py.ok) return;

    expect(isLanguageId("typescript")).toBe(true);
    expect(compareLanguageIds(py.value, ts.value)).toBeLessThan(0);
    expect(compareLanguageIds(ts.value, ts.value)).toBe(0);
    expect(compareLanguageIds(ts.value, py.value)).toBeGreaterThan(0);

    expect(EXECUTION_TIERS).toEqual(["tier0_static", "tier1_exec"]);
    expect(GRAPH_GRANULARITIES).toEqual(["file", "package"]);
  });

  it("rejects malformed LanguageId values fail-closed", () => {
    const empty = createLanguageId("");
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.code).toBe("EMPTY_LANGUAGE_ID");
    }

    for (const invalid of [
      "TypeScript",
      "1python",
      "-go",
      "py_3",
      "go lang",
      "a".repeat(33),
      "../ts",
    ]) {
      const res = createLanguageId(invalid);
      expect(res.ok, `expected '${invalid}' to fail`).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("INVALID_LANGUAGE_ID");
      }
      expect(isLanguageId(invalid)).toBe(false);
    }
    expect(isLanguageId(42)).toBe(false);
  });

  it("formats, parses, validates, and compares ProjectUnitId deterministically", () => {
    const ts = createLanguageId("typescript");
    const py = createLanguageId("python");
    expect(ts.ok && py.ok).toBe(true);
    if (!ts.ok || !py.ok) return;

    const rootUnit = formatProjectUnitId({ languageId: ts.value, rootPath: "." });
    expect(rootUnit.ok).toBe(true);
    if (!rootUnit.ok) return;
    expect(rootUnit.value).toBe("typescript:.");

    const subRoot = createProjectRootPath("services/api");
    expect(subRoot.ok).toBe(true);
    if (!subRoot.ok) return;

    const variantUnit = formatProjectUnitId({
      languageId: py.value,
      rootPath: subRoot.value,
      variant: "pyproject.toml",
    });
    expect(variantUnit.ok).toBe(true);
    if (!variantUnit.ok) return;
    expect(variantUnit.value).toBe("python:services/api#pyproject.toml");

    const parsed = parseProjectUnitId(variantUnit.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.languageId).toBe("python");
    expect(parsed.value.rootPath).toBe("services/api");
    expect(parsed.value.variant).toBe("pyproject.toml");

    const parsedRoot = parseProjectUnitId("typescript:.");
    expect(parsedRoot.ok).toBe(true);
    if (!parsedRoot.ok) return;
    expect(parsedRoot.value.rootPath).toBe(".");
    expect(parsedRoot.value.variant).toBeUndefined();

    expect(createProjectUnitId("typescript:.").ok).toBe(true);
    expect(isProjectUnitId("python:services/api")).toBe(true);
    expect(isProjectRootPath(".")).toBe(true);
    expect(isProjectRootPath("services/api")).toBe(true);
    expect(isProjectRootPath("../escape")).toBe(false);
    expect(compareProjectUnitIds(variantUnit.value, rootUnit.value)).toBeLessThan(0);
    expect(compareProjectUnitIds(rootUnit.value, rootUnit.value)).toBe(0);
  });

  it("rejects malformed, traversal, or ambiguous ProjectUnitId strings", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["", "EMPTY_PROJECT_UNIT_ID"],
      ["typescript", "INVALID_PROJECT_UNIT_ID_FORMAT"],
      [":.", "INVALID_PROJECT_UNIT_ID_FORMAT"],
      ["typescript:a:b", "INVALID_PROJECT_UNIT_ID_FORMAT"],
      ["typescript:.#a#b", "INVALID_PROJECT_UNIT_ID_FORMAT"],
      ["TypeScript:.", "INVALID_PROJECT_UNIT_LANGUAGE"],
      ["python:../escape", "INVALID_PROJECT_UNIT_ROOT"],
      ["python:/abs/path", "INVALID_PROJECT_UNIT_ROOT"],
      ["python:services/api/", "INVALID_PROJECT_UNIT_ROOT"],
      ["python:.", ""],
      ["python:.#", "INVALID_PROJECT_UNIT_VARIANT"],
      ["python:.#bad variant", "INVALID_PROJECT_UNIT_VARIANT"],
      ["python:.#../evil", "INVALID_PROJECT_UNIT_VARIANT"],
    ];

    for (const [raw, expectedCode] of cases) {
      const result = parseProjectUnitId(raw);
      if (expectedCode === "") {
        expect(result.ok).toBe(true);
        continue;
      }
      expect(result.ok, `expected '${raw}' to fail`).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe(expectedCode);
      }
      expect(isProjectUnitId(raw)).toBe(false);
    }
  });

  it("joins and checks POSIX project-relative paths without traversal or prefix collision", () => {
    const joinedFromRoot = joinProjectRelativePath(".", "src/index.ts");
    expect(joinedFromRoot.ok).toBe(true);
    if (joinedFromRoot.ok) {
      expect(joinedFromRoot.value).toBe("src/index.ts");
    }

    const appRoot = mustWorkspacePath("packages/app");
    const joinedFromSub = joinProjectRelativePath(appRoot, "src\\handler.py");
    expect(joinedFromSub.ok).toBe(true);
    if (joinedFromSub.ok) {
      expect(joinedFromSub.value).toBe("packages/app/src/handler.py");
    }

    expect(joinProjectRelativePath(appRoot, "../secret.py").ok).toBe(false);
    expect(joinProjectRelativePath(appRoot, "/etc/passwd").ok).toBe(false);
    expect(joinProjectRelativePath(".", "").ok).toBe(false);

    expect(isPathInsideProjectRoot(mustWorkspacePath("src/a.ts"), ".")).toBe(true);
    expect(isPathInsideProjectRoot(mustWorkspacePath("packages/app/src/a.py"), appRoot)).toBe(true);
    expect(isPathInsideProjectRoot(appRoot, appRoot)).toBe(true);
    expect(isPathInsideProjectRoot(mustWorkspacePath("packages/app2/src/a.py"), appRoot)).toBe(
      false,
    );
    expect(isPathInsideProjectRoot(mustWorkspacePath("other/a.py"), appRoot)).toBe(false);
  });

  it("keeps sym:v1 backward compatibility while supporting new cross-language SymbolKinds", () => {
    const expectedKinds = [
      "function",
      "class",
      "interface",
      "type",
      "variable",
      "method",
      "module",
      "struct",
      "enum",
      "trait",
      "constant",
    ] as const;
    expect(SYMBOL_KINDS).toEqual(expectedKinds);

    const pyFile = mustWorkspacePath("services/billing.py");
    for (const kind of ["method", "module", "struct", "enum", "trait", "constant"] as const) {
      const name = kind === "method" ? "BillingService.charge" : `Sample_${kind}`;
      const formatted = formatSymbolId({ file: pyFile, kind, name });
      expect(formatted.ok).toBe(true);
      if (!formatted.ok) return;
      expect(formatted.value).toBe(`sym:v1|services/billing.py|${kind}|${name}`);

      const parsed = parseSymbolId(formatted.value);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.value.kind).toBe(kind);
      expect(parsed.value.name).toBe(name);
    }
  });
});
