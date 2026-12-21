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

  it("tracks active trees and disposes runtime idempotently without double-freeing caller-disposed trees", async () => {
    const runtime = createTreeSitterRuntime();
    expect(runtime.isDisposed).toBe(false);

    const parsed1 = await runtime.parseSource("python", "A = 1\n");
    const parsed2 = await runtime.parseSource("python", "B = 2\n");
    expect(parsed1.ok && parsed2.ok).toBe(true);
    if (!parsed1.ok || !parsed2.ok) return;

    // Caller disposes tree 1 explicitly; tree 2 remains open for runtime.dispose().
    parsed1.value.dispose();
    expect(parsed1.value.isDisposed).toBe(true);
    expect(parsed2.value.isDisposed).toBe(false);

    runtime.dispose();
    expect(runtime.isDisposed).toBe(true);
    expect(parsed2.value.isDisposed).toBe(true);

    // Calling runtime.dispose() and tree.dispose() again must remain strictly idempotent.
    expect(() => runtime.dispose()).not.toThrow();
    expect(() => parsed1.value.dispose()).not.toThrow();
    expect(() => parsed2.value.dispose()).not.toThrow();

    // Post-dispose operations fail closed with RUNTIME_DISPOSED.
    const afterDispose = await runtime.parseSource("python", "C = 3\n");
    expect(afterDispose.ok).toBe(false);
    if (!afterDispose.ok) {
      expect(afterDispose.error.code).toBe("RUNTIME_DISPOSED");
    }
  });
});
