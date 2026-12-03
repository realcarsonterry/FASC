import { describe, expect, it } from "vitest";
import {
  applyTextHunks,
  countChangedLinesBetweenTexts,
} from "../../../src/modules/patching/domain/hunkApplier.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string) {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid workspace path in test: ${raw}`);
  }
  return result.value;
}

describe("hunkApplier", () => {
  it("applies a unique exact match and counts changed lines accurately", () => {
    const source = "export function add(a: number, b: number): number {\n  return a + b;\n}\n";
    const result = applyTextHunks(
      source,
      [{ oldText: "  return a + b;", newText: "  const sum = a + b;\n  return sum;" }],
      wp("src/math.ts"),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.content).toBe(
      "export function add(a: number, b: number): number {\n  const sum = a + b;\n  return sum;\n}\n",
    );
    expect(result.value.changedLines).toBe(3);
  });

  it("applies multiple non-overlapping hunks in descending offset order regardless of input order", () => {
    const source = "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n";
    const result = applyTextHunks(
      source,
      [
        { oldText: "const c = 3;", newText: "const c = 30;\nconst c2 = 31;" },
        { oldText: "const a = 1;", newText: "const a = 10;" },
      ],
      wp("src/vars.ts"),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.content).toBe(
      "const a = 10;\nconst b = 2;\nconst c = 30;\nconst c2 = 31;\nconst d = 4;\n",
    );
    expect(result.value.changedLines).toBe(5);
  });

  it("preserves CRLF line endings when input file uses CRLF and hunks use LF", () => {
    const source = "line1\r\nline2\r\nline3\r\n";
    const result = applyTextHunks(
      source,
      [{ oldText: "line2", newText: "line2a\nline2b" }],
      wp("src/crlf.ts"),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.content).toBe("line1\r\nline2a\r\nline2b\r\nline3\r\n");
  });

  it("rejects empty hunk anchor with EMPTY_HUNK_ANCHOR", () => {
    const result = applyTextHunks("const x = 1;\n", [{ oldText: "", newText: "const y = 2;" }], wp("src/a.ts"));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("EMPTY_HUNK_ANCHOR");
      expect(result.error.file).toBe("src/a.ts");
    }
  });

  it("rejects missing hunk anchor with HUNK_NOT_FOUND", () => {
    const result = applyTextHunks(
      "const x = 1;\n",
      [{ oldText: "const missing = 99;", newText: "const z = 1;" }],
      wp("src/a.ts"),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("HUNK_NOT_FOUND");
    }
  });

  it("rejects ambiguous hunk anchor matching multiple locations with HUNK_AMBIGUOUS_MATCH", () => {
    const result = applyTextHunks(
      "log('hi');\nlog('hi');\n",
      [{ oldText: "log('hi');", newText: "log('bye');" }],
      wp("src/a.ts"),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("HUNK_AMBIGUOUS_MATCH");
    }
  });

  it("rejects overlapping hunks with HUNK_OVERLAP", () => {
    const result = applyTextHunks(
      "alpha\nbeta\ngamma\n",
      [
        { oldText: "alpha\nbeta", newText: "A\nB" },
        { oldText: "beta\ngamma", newText: "B\nG" },
      ],
      wp("src/a.ts"),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("HUNK_OVERLAP");
    }
  });

  it("trims unchanged prefix/suffix context lines when counting changed lines", () => {
    expect(countChangedLinesBetweenTexts("a\nb\nc\n", "a\nB\nc\n")).toBe(2);
    expect(countChangedLinesBetweenTexts("", "a\nb\n")).toBe(2);
    expect(countChangedLinesBetweenTexts("a\nb\n", "")).toBe(2);
  });
});
