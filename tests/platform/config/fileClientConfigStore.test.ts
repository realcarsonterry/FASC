import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFileClientConfigStore,
  resolveVerifiedClientConfigPath,
} from "../../../src/platform/config/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-mcp-config-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("platform/config — default path resolution and atomic backup writer", () => {
  it("resolves verified platform default paths and fails closed for claude on linux", () => {
    const cursorWin = resolveVerifiedClientConfigPath("cursor", {
      platform: "win32",
      homeDir: "/users/alice",
      env: {},
    });
    expect(cursorWin.ok).toBe(true);
    if (cursorWin.ok) {
      expect(cursorWin.value).toBe(path.join("/users/alice", ".cursor", "mcp.json"));
    }

    const claudeWin = resolveVerifiedClientConfigPath("claude", {
      platform: "win32",
      homeDir: "/users/alice",
      env: { APPDATA: "/users/alice/AppData/Roaming" },
    });
    expect(claudeWin.ok).toBe(true);
    if (claudeWin.ok) {
      expect(claudeWin.value).toBe(
        path.join("/users/alice/AppData/Roaming", "Claude", "claude_desktop_config.json"),
      );
    }

    const claudeMac = resolveVerifiedClientConfigPath("claude", {
      platform: "darwin",
      homeDir: "/Users/alice",
      env: {},
    });
    expect(claudeMac.ok).toBe(true);
    if (claudeMac.ok) {
      expect(claudeMac.value).toBe(
        path.join(
          "/Users/alice",
          "Library",
          "Application Support",
          "Claude",
          "claude_desktop_config.json",
        ),
      );
    }

    const claudeLinux = resolveVerifiedClientConfigPath("claude", {
      platform: "linux",
      homeDir: "/home/alice",
      env: {},
    });
    expect(claudeLinux.ok).toBe(false);
    if (!claudeLinux.ok) {
      expect(claudeLinux.error.code).toBe("DEFAULT_PATH_UNAVAILABLE");
    }
  });

  it("creates missing parent dirs on initial write and creates exact backup on subsequent update", () => {
    const root = createTempDir();
    const store = createFileClientConfigStore();
    const configPath = path.join(root, "nested", "client", "mcp.json");

    expect(store.readConfigFile(configPath)).toEqual({ ok: true, value: null });

    const initialContent = '{"mcpServers":{"other":{"url":"https://example.com/mcp"}}}\n';
    const firstWrite = store.backupAndWriteAtomically(configPath, initialContent);
    expect(firstWrite.ok).toBe(true);
    if (firstWrite.ok) {
      expect(firstWrite.value.backupPath).toBeUndefined();
    }
    expect(fs.readFileSync(configPath, "utf8")).toBe(initialContent);

    const updatedContent =
      '{"mcpServers":{"other":{"url":"https://example.com/mcp"},"refact-mcp":{"command":"npx","args":["-y","refact-mcp","serve"]}}}\n';
    const secondWrite = store.backupAndWriteAtomically(configPath, updatedContent);
    expect(secondWrite.ok).toBe(true);
    if (secondWrite.ok) {
      expect(secondWrite.value.backupPath).toBeDefined();
      const backupPath = secondWrite.value.backupPath as string;
      expect(fs.existsSync(backupPath)).toBe(true);
      expect(fs.readFileSync(backupPath, "utf8")).toBe(initialContent);
    }
    expect(fs.readFileSync(configPath, "utf8")).toBe(updatedContent);

    const remainingFiles = fs.readdirSync(path.dirname(configPath));
    expect(remainingFiles.some((name) => name.endsWith(".refact-tmp"))).toBe(false);
  });

  it("returns CONFIG_READ_ERROR when target path points to a directory", () => {
    const root = createTempDir();
    const store = createFileClientConfigStore();
    const result = store.readConfigFile(root);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("CONFIG_READ_ERROR");
    }
  });
});
