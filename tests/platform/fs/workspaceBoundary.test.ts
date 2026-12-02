import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceBoundary } from "../../../src/platform/fs/workspaceBoundary.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("WorkspaceBoundary", () => {
  it("normalizes Windows separators and round-trips workspace paths", () => {
    const workspaceDir = createTempDir("refact-boundary-");
    const nestedDir = path.join(workspaceDir, "src", "nested");
    fs.mkdirSync(nestedDir, { recursive: true });
    const filePath = path.join(nestedDir, "sample.ts");
    fs.writeFileSync(filePath, "export const x = 1;\n", "utf8");

    const boundaryResult = createWorkspaceBoundary(workspaceDir);
    expect(boundaryResult.ok).toBe(true);
    if (!boundaryResult.ok) {
      return;
    }

    const fromBackslash = boundaryResult.value.toWorkspacePath("src\\nested\\sample.ts");
    expect(fromBackslash.ok).toBe(true);
    if (!fromBackslash.ok) {
      return;
    }
    expect(fromBackslash.value).toBe("src/nested/sample.ts");

    const backToAbs = boundaryResult.value.toAbsolutePath(fromBackslash.value);
    expect(backToAbs.ok).toBe(true);
    if (backToAbs.ok) {
      expect(path.basename(backToAbs.value)).toBe("sample.ts");
    }

    const fromAbs = boundaryResult.value.toWorkspacePath(filePath);
    expect(fromAbs.ok).toBe(true);
    if (fromAbs.ok) {
      expect(fromAbs.value).toBe("src/nested/sample.ts");
    }
  });

  it("rejects path traversal and sibling-prefix paths outside workspace", () => {
    const parentDir = createTempDir("refact-parent-");
    const workspaceDir = path.join(parentDir, "app");
    const siblingDir = path.join(parentDir, "app-secret");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });
    const siblingFile = path.join(siblingDir, "leak.ts");
    fs.writeFileSync(siblingFile, "export const secret = true;\n", "utf8");

    const boundaryResult = createWorkspaceBoundary(workspaceDir);
    expect(boundaryResult.ok).toBe(true);
    if (!boundaryResult.ok) {
      return;
    }

    const traversal = boundaryResult.value.toWorkspacePath("../app-secret/leak.ts");
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) {
      expect(traversal.error.code).toBe("PATH_OUTSIDE_WORKSPACE");
    }

    const siblingAbs = boundaryResult.value.toWorkspacePath(siblingFile);
    expect(siblingAbs.ok).toBe(false);
    if (!siblingAbs.ok) {
      expect(siblingAbs.error.code).toBe("PATH_OUTSIDE_WORKSPACE");
    }
  });

  it("rejects symlink escapes pointing outside workspace (existing and non-existing descendants)", () => {
    const parentDir = createTempDir("refact-symlink-");
    const workspaceDir = path.join(parentDir, "workspace");
    const outsideDir = path.join(parentDir, "outside");
    const linkedDir = path.join(workspaceDir, "linked-outside");
    const linkedSecret = path.join(linkedDir, "secret.ts");
    const outsideSecret = path.join(outsideDir, "secret.ts");

    fs.mkdirSync(linkedDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(linkedSecret, "export const placeholder = 1;\n", "utf8");
    fs.writeFileSync(outsideSecret, "export const secret = 1;\n", "utf8");

    const boundaryResult = createWorkspaceBoundary(workspaceDir);
    expect(boundaryResult.ok).toBe(true);
    if (!boundaryResult.ok) {
      return;
    }

    const originalRealpath = fs.realpathSync.native;
    const realLinkedDir = originalRealpath(linkedDir);
    const realLinkedSecret = originalRealpath(linkedSecret);
    const realOutsideDir = originalRealpath(outsideDir);
    const realOutsideSecret = originalRealpath(outsideSecret);

    // Simulate OS symlink resolution pointing outside workspace root (works across OS privilege levels)
    vi.spyOn(fs.realpathSync, "native").mockImplementation((targetPath) => {
      const normalized = path.resolve(String(targetPath));
      if (normalized.toLowerCase() === realLinkedSecret.toLowerCase()) {
        return realOutsideSecret;
      }
      if (normalized.toLowerCase() === realLinkedDir.toLowerCase()) {
        return realOutsideDir;
      }
      return originalRealpath(targetPath);
    });

    const escaped = boundaryResult.value.toWorkspacePath("linked-outside/secret.ts");
    expect(escaped.ok).toBe(false);
    if (!escaped.ok) {
      expect(escaped.error.code).toBe("SYMLINK_ESCAPE");
    }

    const wp = createWorkspacePath("linked-outside/nonexistent.ts");
    expect(wp.ok).toBe(true);
    if (wp.ok) {
      const escapedFuture = boundaryResult.value.toAbsolutePath(wp.value);
      expect(escapedFuture.ok).toBe(false);
      if (!escapedFuture.ok) {
        expect(escapedFuture.error.code).toBe("SYMLINK_ESCAPE");
      }
    }
  });

  it("rejects missing root directories and file paths used as roots", () => {
    const parentDir = createTempDir("refact-root-");
    const missing = createWorkspaceBoundary(path.join(parentDir, "does-not-exist"));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("WORKSPACE_ROOT_NOT_FOUND");
    }

    const regularFile = path.join(parentDir, "file.txt");
    fs.writeFileSync(regularFile, "hello", "utf8");
    const notDir = createWorkspaceBoundary(regularFile);
    expect(notDir.ok).toBe(false);
    if (!notDir.ok) {
      expect(notDir.error.code).toBe("WORKSPACE_ROOT_NOT_DIRECTORY");
    }
  });

  it("handles OS root path aliases (e.g. Windows 8.3 RUNNER~1 or macOS /var -> /private/var)", () => {
    const parentDir = createTempDir("refact-alias-");
    const aliasWorkspace = path.join(parentDir, "RUNNER~1", "workspace");
    const canonicalWorkspace = path.join(parentDir, "runneradmin", "workspace");
    const aliasFile = path.join(aliasWorkspace, "src", "nested", "sample.ts");
    const canonicalFile = path.join(canonicalWorkspace, "src", "nested", "sample.ts");
    const outsideFile = path.join(parentDir, "RUNNER~1", "outside", "leak.ts");
    const canonicalOutside = path.join(parentDir, "runneradmin", "outside", "leak.ts");

    fs.mkdirSync(path.dirname(aliasFile), { recursive: true });
    fs.mkdirSync(path.dirname(canonicalFile), { recursive: true });
    fs.mkdirSync(path.dirname(outsideFile), { recursive: true });
    fs.writeFileSync(aliasFile, "export const ok = 1;\n", "utf8");
    fs.writeFileSync(canonicalFile, "export const ok = 1;\n", "utf8");
    fs.writeFileSync(outsideFile, "export const secret = 1;\n", "utf8");

    const originalRealpath = fs.realpathSync.native;
    const realAliasWorkspace = originalRealpath(aliasWorkspace);
    const realAliasFile = originalRealpath(aliasFile);
    const realCanonicalWorkspace = originalRealpath(canonicalWorkspace);
    const realCanonicalFile = originalRealpath(canonicalFile);
    const realOutsideFile = originalRealpath(outsideFile);

    vi.spyOn(fs.realpathSync, "native").mockImplementation((targetPath) => {
      const normalized = path.resolve(String(targetPath));
      if (normalized.toLowerCase() === realAliasWorkspace.toLowerCase()) {
        return realCanonicalWorkspace;
      }
      if (normalized.toLowerCase() === realAliasFile.toLowerCase()) {
        return realCanonicalFile;
      }
      if (normalized.toLowerCase() === realOutsideFile.toLowerCase()) {
        return canonicalOutside;
      }
      return originalRealpath(targetPath);
    });

    const boundaryResult = createWorkspaceBoundary(aliasWorkspace);
    expect(boundaryResult.ok).toBe(true);
    if (!boundaryResult.ok) {
      return;
    }

    const insideViaAlias = boundaryResult.value.toWorkspacePath(aliasFile);
    expect(insideViaAlias.ok).toBe(true);
    if (insideViaAlias.ok) {
      expect(insideViaAlias.value).toBe("src/nested/sample.ts");
    }

    const outsideViaAlias = boundaryResult.value.toWorkspacePath(outsideFile);
    expect(outsideViaAlias.ok).toBe(false);
    if (!outsideViaAlias.ok) {
      expect(outsideViaAlias.error.code).toBe("PATH_OUTSIDE_WORKSPACE");
    }
  });
});
