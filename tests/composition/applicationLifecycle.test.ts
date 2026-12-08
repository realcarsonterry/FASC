import { describe, expect, it, vi } from "vitest";
import {
  createApplication,
  withOwnedApplication,
} from "../../src/composition/createApplication.js";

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
});
