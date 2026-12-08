import os from "node:os";
import { describe, expect, it } from "vitest";
import {
  collectComments,
  collectSyntaxErrors,
  countEffectiveLines,
  createTreeSitterRuntime,
  toOneBasedPosition,
} from "../../../src/platform/treesitter/index.js";

describe("platform/treesitter WASM runtime and AST utils", () => {
  it("initializes idempotently, parses valid Python source, and disposes cleanly", async () => {
    const runtime = createTreeSitterRuntime();
    const initA = await runtime.ensureInitialized();
    const initB = await runtime.ensureInitialized();
    expect(initA.ok).toBe(true);
    expect(initB.ok).toBe(true);

    const source = [
      "# Leading comment",
      "def greet(name: str) -> str:",
      '    """',
      "    # Not a real comment",
      '    """',
      '    return f"hello {name}"  # trailing comment',
      "",
    ].join("\n");

    const parsed = await runtime.parseSource("python", source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const tree = parsed.value;
    expect(tree.hasError).toBe(false);
    expect(tree.isDisposed).toBe(false);
    expect(tree.rootNode.type).toBe("module");
    expect(collectSyntaxErrors(tree.rootNode)).toHaveLength(0);

    const comments = collectComments(tree.rootNode);
    expect(comments.map((node) => node.text)).toEqual([
      "# Leading comment",
      "# trailing comment",
    ]);
    expect(toOneBasedPosition(comments[0]!.startPosition)).toEqual({ line: 1, column: 1 });
    expect(countEffectiveLines(tree.rootNode, { stringNodeTypes: new Set(["string"]) })).toBeGreaterThanOrEqual(4);

    tree.dispose();
    expect(tree.isDisposed).toBe(true);
    expect(() => tree.dispose()).not.toThrow();
    expect(() => tree.rootNode).toThrow(/disposed/i);
  });

  it("detects ERROR and MISSING nodes on invalid Python syntax", async () => {
    const runtime = createTreeSitterRuntime();
    const broken = "def broken(x, :\n    return x +\n";
    const parsed = await runtime.parseSource("python", broken);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const tree = parsed.value;
    try {
      expect(tree.hasError).toBe(true);
      const errors = collectSyntaxErrors(tree.rootNode);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.every((e) => e.position.line >= 1 && e.position.column >= 1)).toBe(true);
    } finally {
      tree.dispose();
    }
  });

  it("fails closed when a configured grammar override path does not exist", async () => {
    const runtime = createTreeSitterRuntime({
      grammarPathOverrides: {
        python: `${os.tmpdir()}/definitely-missing-tree-sitter-python.wasm`,
      },
    });
    const parsed = await runtime.parseSource("python", "x = 1\n");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.code).toBe("GRAMMAR_ASSET_NOT_FOUND");
    }
  });

  it("initializes independent runtime instances even when cwd is outside the repository", async () => {
    const originalCwd = process.cwd();
    process.chdir(os.tmpdir());
    try {
      const runtime = createTreeSitterRuntime();
      const parsed = await runtime.parseSource("python", "VALUE = 42\n");
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.hasError).toBe(false);
        parsed.value.dispose();
      }
    } finally {
      process.chdir(originalCwd);
    }
  });
});
