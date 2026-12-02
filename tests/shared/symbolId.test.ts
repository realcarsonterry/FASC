import { describe, expect, it } from "vitest";
import {
  ANONYMOUS_DEFAULT_SYMBOL_NAME,
  formatSymbolId,
  isSymbolId,
  parseSymbolId,
} from "../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";

describe("shared/symbolId", () => {
  it("formats and parses standard symbol ids losslessly", () => {
    const file = createWorkspacePath("src/godService.ts");
    expect(file.ok).toBe(true);
    if (!file.ok) return;

    const formatted = formatSymbolId({
      file: file.value,
      kind: "function",
      name: "calculateOrderTotal",
    });
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) return;

    expect(formatted.value).toBe("sym:v1|src/godService.ts|function|calculateOrderTotal");
    expect(isSymbolId(formatted.value)).toBe(true);

    const parsed = parseSymbolId(formatted.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.value.file).toBe("src/godService.ts");
    expect(parsed.value.kind).toBe("function");
    expect(parsed.value.name).toBe("calculateOrderTotal");
    expect(parsed.value.disambiguator).toBeUndefined();
  });

  it("supports disambiguators and special characters via percent-encoding", () => {
    const file = createWorkspacePath("src/special%file|name.ts");
    expect(file.ok).toBe(true);
    if (!file.ok) return;

    const formatted = formatSymbolId({
      file: file.value,
      kind: "function",
      name: ANONYMOUS_DEFAULT_SYMBOL_NAME,
      disambiguator: "ov:deadbeef#2",
    });
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) return;

    const parsed = parseSymbolId(formatted.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.value.file).toBe("src/special%file|name.ts");
    expect(parsed.value.name).toBe("<default>");
    expect(parsed.value.disambiguator).toBe("ov:deadbeef#2");
  });

  it("rejects malformed, traversal, unknown-kind, and invalid-disambiguator symbol ids", () => {
    expect(parseSymbolId("").ok).toBe(false);
    expect(parseSymbolId("sym:v2|src/a.ts|function|foo").ok).toBe(false);
    expect(parseSymbolId("sym:v1|../escape.ts|function|foo").ok).toBe(false);
    expect(parseSymbolId("sym:v1|src/a.ts|unknownKind|foo").ok).toBe(false);
    expect(parseSymbolId("sym:v1|src/a.ts|function|foo|line:12").ok).toBe(false);
    expect(parseSymbolId("sym:v1|src/a.ts|function|foo|extra|segment").ok).toBe(false);
    expect(isSymbolId("not-a-symbol-id")).toBe(false);
  });
});
