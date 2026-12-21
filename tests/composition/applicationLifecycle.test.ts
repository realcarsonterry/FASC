import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createApplication,
  withOwnedApplication,
} from "../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import { createTreeSitterRuntime } from "../../src/platform/treesitter/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");

describe("composition/createApplication lifecycle", () => {
  it("exposes an idempotent non-throwing dispose() across sequential and concurrent calls", async () => {
    const app = createApplication({ storageMode: "memory" });

    await expect(app.dispose()).resolves.toBeUndefined();
    await expect(app.dispose()).resolves.toBeUndefined();
    await expect(Promise.all([app.dispose(), app.dispose(), app.dispose()])).resolves.toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("deterministically disposes the owned application on normal completion", async () => {
    const dispose = vi.fn(async () => Promise.resolve());
    const result = await withOwnedApplication(
      () => ({ dispose }),
      async () => 42,
    );

    expect(result).toBe(42);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("never swallows the primary business error when dispose() also throws", async () => {
    const disposeError = new Error("dispose exploded");
    const dispose = vi.fn(async () => {
      throw disposeError;
    });
    const onDisposeError = vi.fn();

    await expect(
      withOwnedApplication(
        () => ({ dispose }),
        async () => {
          throw new Error("primary workflow failure");
        },
        onDisposeError,
      ),
    ).rejects.toThrow("primary workflow failure");

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(onDisposeError).toHaveBeenCalledTimes(1);
    expect(onDisposeError).toHaveBeenCalledWith(disposeError);
  });

  it("enforces single-owner idempotent disposal across bare language adapters and externally injected Tree-sitter runtimes (R2-02)", async () => {
    // 1. Bare Python / Go / TypeScript adapters own their internal runtime and dispose idempotently.
    const barePy = createPythonLanguageAdapter();
    const bareGo = createGoLanguageAdapter();
    const bareTs = createTypeScriptLanguageAdapter();

    const pyCheck = await barePy.syntaxAndPatch.verifyWrittenSyntax([
      { file: "ok.py" as never, content: "def f() -> int:\n    return 1\n" },
    ]);
    expect(pyCheck.ok).toBe(true);
    const goCheck = await bareGo.syntaxAndPatch.verifyWrittenSyntax([
      { file: "main.go" as never, content: "package main\nfunc main() {}\n" },
    ]);
    expect(goCheck.ok).toBe(true);

    await expect(Promise.resolve(barePy.dispose?.())).resolves.toBeUndefined();
    await expect(Promise.resolve(barePy.dispose?.())).resolves.toBeUndefined();
    await expect(Promise.resolve(bareGo.dispose?.())).resolves.toBeUndefined();
    await expect(Promise.resolve(bareGo.dispose?.())).resolves.toBeUndefined();
    await expect(Promise.resolve(bareTs.dispose?.())).resolves.toBeUndefined();

    // 2. Externally injected TreeSitterRuntime stays owned by the caller (adapter.dispose must NOT dispose it).
    const sharedRuntime = createTreeSitterRuntime();
    const sharedPy = createPythonLanguageAdapter({ treeSitterRuntime: sharedRuntime });
    const sharedGo = createGoLanguageAdapter({ treeSitterRuntime: sharedRuntime });

    await sharedPy.dispose?.();
    await sharedGo.dispose?.();
    expect(sharedRuntime.isDisposed).toBe(false);
    const stillUsable = await sharedRuntime.parseSource("python", "X = 1\n");
    expect(stillUsable.ok).toBe(true);
    if (stillUsable.ok) {
      stillUsable.value.dispose();
    }
    sharedRuntime.dispose();
    expect(sharedRuntime.isDisposed).toBe(true);

    // 3. Real subprocess exit with bare Python & Go adapters must exit cleanly with code 0 (no libuv async.c assertion).
    const distPyUrl = pathToFileURL(path.join(REPO_ROOT, "dist", "languages", "python", "public.js")).href;
    const distGoUrl = pathToFileURL(path.join(REPO_ROOT, "dist", "languages", "go", "public.js")).href;
    const script = [
      `import { createPythonLanguageAdapter } from ${JSON.stringify(distPyUrl)};`,
      `import { createGoLanguageAdapter } from ${JSON.stringify(distGoUrl)};`,
      "const py = createPythonLanguageAdapter();",
      "const go = createGoLanguageAdapter();",
      "await py.syntaxAndPatch.verifyWrittenSyntax([{ file: 'a.py', content: 'x = 1\\n' }]);",
      "await go.syntaxAndPatch.verifyWrittenSyntax([{ file: 'a.go', content: 'package main\\n' }]);",
      "await py.dispose?.(); await py.dispose?.();",
      "await go.dispose?.(); await go.dispose?.();",
      "process.stdout.write('CLEAN_EXIT\\n');",
    ].join("\n");
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(out.trim()).toBe("CLEAN_EXIT");
  });
});
