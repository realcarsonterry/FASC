import { describe, expect, it } from "vitest";
import { SUPPORTED_RENAME_SYMBOL_KINDS } from "../../../src/languages/contracts/public.js";
import { isSupportedRenameSymbolKind } from "../../../src/languages/typescript/transforms/supportMatrix.js";
import type { SymbolKind } from "../../../src/shared/symbolId.js";

describe("languages/typescript/transforms/supportMatrix", () => {
  it("keeps TypeScript rename symbol kinds strictly locked to the 5 supported TS kinds even when cross-language contract expands", () => {
    expect(SUPPORTED_RENAME_SYMBOL_KINDS).toEqual([
      "function",
      "class",
      "interface",
      "type",
      "variable",
      "struct",
      "method",
      "constant",
    ]);

    const allowedTsKinds: readonly SymbolKind[] = [
      "function",
      "class",
      "interface",
      "type",
      "variable",
    ];
    for (const kind of allowedTsKinds) {
      expect(isSupportedRenameSymbolKind(kind)).toBe(true);
    }

    const nonTsKinds: readonly SymbolKind[] = ["struct", "method", "constant"];
    for (const kind of nonTsKinds) {
      expect(isSupportedRenameSymbolKind(kind)).toBe(false);
    }
  });
});
