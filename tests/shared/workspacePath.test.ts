import { describe, expect, it } from "vitest";
import {
  compareWorkspacePaths,
  createWorkspacePath,
  isWorkspacePath,
} from "../../src/shared/workspacePath.js";

describe("WorkspacePath", () => {
  it("accepts clean relative POSIX paths and normalizes Windows separators", () => {
    const posix = createWorkspacePath("src/orderFlow.ts");
    expect(posix.ok).toBe(true);
    if (posix.ok) {
      expect(posix.value).toBe("src/orderFlow.ts");
    }

    const win = createWorkspacePath("src\\nested\\billingFlow.ts");
    expect(win.ok).toBe(true);
    if (win.ok) {
      expect(win.value).toBe("src/nested/billingFlow.ts");
    }
  });

  it("rejects empty, absolute, Windows drive, UNC, traversal, dot, trailing slash, and null-byte paths", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["", "EMPTY_PATH"],
      ["src/file\0.ts", "NULL_BYTE_IN_PATH"],
      ["/etc/passwd", "ABSOLUTE_PATH_FORBIDDEN"],
      ["\\Windows\\System32", "ABSOLUTE_PATH_FORBIDDEN"],
      ["C:\\Users\\demo\\file.ts", "ABSOLUTE_PATH_FORBIDDEN"],
      ["c:/Users/demo/file.ts", "ABSOLUTE_PATH_FORBIDDEN"],
      ["\\\\server\\share\\file.ts", "ABSOLUTE_PATH_FORBIDDEN"],
      ["../secret.ts", "PATH_TRAVERSAL_FORBIDDEN"],
      ["src/../../secret.ts", "PATH_TRAVERSAL_FORBIDDEN"],
      ["./src/index.ts", "INVALID_PATH_SEGMENT"],
      ["src/./index.ts", "INVALID_PATH_SEGMENT"],
      ["src/dir/", "INVALID_PATH_SEGMENT"],
      ["src//index.ts", "INVALID_PATH_SEGMENT"],
    ];

    for (const [raw, expectedCode] of cases) {
      const result = createWorkspacePath(raw);
      expect(result.ok, `expected '${raw}' to fail`).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe(expectedCode);
      }
      expect(isWorkspacePath(raw)).toBe(false);
    }
  });

  it("compares WorkspacePaths deterministically by code point", () => {
    const a = createWorkspacePath("src/a.ts");
    const b = createWorkspacePath("src/b.ts");
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(compareWorkspacePaths(a.value, b.value)).toBe(-1);
      expect(compareWorkspacePaths(b.value, a.value)).toBe(1);
      expect(compareWorkspacePaths(a.value, a.value)).toBe(0);
    }
  });
});
