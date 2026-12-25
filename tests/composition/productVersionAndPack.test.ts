import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";
import { readProductVersion } from "../../src/composition/productVersion.js";
import { SARIF_SUPPORTED_VERSION } from "../../src/modules/sarif/public.js";
import { ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION } from "../../src/platform/storage/index.js";
import { EVIDENCE_SCHEMA_VERSION } from "../../src/workflows/evidence/index.js";
import { ANALYSIS_SNAPSHOT_ANALYZER_VERSION } from "../../src/workflows/shared/analysisSnapshotCachePort.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, "package.json");
const DIST_CLI_ENTRY = path.join(REPO_ROOT, "dist", "composition", "cliEntry.js");
const DIST_MCP_ENTRY = path.join(REPO_ROOT, "dist", "composition", "mcpEntry.js");
const DIST_WASM_DIR = path.join(REPO_ROOT, "dist", "platform", "treesitter", "wasm");

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface PackageManifest {
  readonly name: string;
  readonly version: string;
  readonly repository: { readonly type: string; readonly url: string };
  readonly bin: Readonly<Record<string, string>>;
  readonly files: readonly string[];
}

function loadPackageManifest(): PackageManifest {
  return JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, "utf8")) as PackageManifest;
}

beforeAll(() => {
  expect(fs.existsSync(DIST_CLI_ENTRY)).toBe(true);
  expect(fs.existsSync(DIST_MCP_ENTRY)).toBe(true);
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("product version single source of truth & packaging readiness (34.3 / D-20)", () => {
  it("reads package.json version as the single product version and fails closed on malformed manifests", () => {
    const pkg = loadPackageManifest();
    expect(readProductVersion()).toBe(pkg.version);

    const dir = createTempDir("fasc-pkg-version-");
    expect(() => readProductVersion(path.join(dir, "missing.json"))).toThrow(/Failed to read/);

    const badJson = path.join(dir, "bad.json");
    fs.writeFileSync(badJson, "{ not-json", "utf8");
    expect(() => readProductVersion(badJson)).toThrow(/Failed to parse/);

    const arrayJson = path.join(dir, "array.json");
    fs.writeFileSync(arrayJson, "[]", "utf8");
    expect(() => readProductVersion(arrayJson)).toThrow(/top-level JSON object/);

    const emptyVersion = path.join(dir, "empty-version.json");
    fs.writeFileSync(emptyVersion, JSON.stringify({ name: "fasc", version: "   " }), "utf8");
    expect(() => readProductVersion(emptyVersion)).toThrow(/missing non-empty string 'version'/);

    const customVersion = path.join(dir, "custom.json");
    fs.writeFileSync(customVersion, JSON.stringify({ name: "fasc", version: "2.3.4-rc.1" }), "utf8");
    expect(readProductVersion(customVersion)).toBe("2.3.4-rc.1");
  });

  it("injects package.json version into CLI and MCP while keeping protocol/cache/evidence/SARIF versions independent", async () => {
    const pkg = loadPackageManifest();
    const app = createApplication({ storageMode: "memory" });

    try {
      expect(app.productVersion).toBe(pkg.version);

      let cliOut = "";
      let cliErr = "";
      const exitCode = await runCli(["node", "fasc", "--version"], app, {
        writeStdout: (text) => {
          cliOut += text;
        },
        writeStderr: (text) => {
          cliErr += text;
        },
      });
      expect(exitCode).toBe(0);
      expect(cliErr).toBe("");
      expect(cliOut.trim()).toBe(pkg.version);

      const handle = createMcpServerInstance(app);
      const client = new Client({ name: "version-check-client", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([handle.connect(serverTransport), client.connect(clientTransport)]);
      try {
        expect(client.getServerVersion()).toEqual({
          name: "fasc",
          version: pkg.version,
        });
      } finally {
        await client.close();
        await handle.shutdown();
      }

      // Independent protocol/analyzer/cache/evidence/SARIF versions remain decoupled from package.json#version
      expect(ANALYSIS_SNAPSHOT_ANALYZER_VERSION).toBe("2.2.0");
      expect(ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION).toBe("1.0");
      expect(EVIDENCE_SCHEMA_VERSION).toBe("1.0");
      expect(SARIF_SUPPORTED_VERSION).toBe("2.1.0");
    } finally {
      await app.dispose();
    }
  });

  it("verifies package.json bin/files/WASM manifest cleanliness and zero planning doc leaks", () => {
    const pkg = loadPackageManifest();
    expect(pkg.name).toBe("fasc");
    expect(pkg.repository.type).toBe("git");
    expect(pkg.repository.url).toContain("github.com/");
    expect(pkg.bin).toEqual({
      fasc: "./dist/composition/cliEntry.js",
      "fasc-server": "./dist/composition/mcpEntry.js",
    });

    for (const requiredFile of [
      "dist",
      "README.md",
      "LICENSE",
      "SECURITY.md",
      "docs/security-and-limitations.md",
      "docs/supported-transformations.md",
      "docs/worktree-recovery.md",
      "docs/adr/ADR-0001-worktree-dependencies.md",
      "docs/adr/ADR-0002-multilanguage-architecture.md",
      "docs/adr/ADR-0003-external-tooling-orchestration.md",
      "docs/adr/ADR-0004-api-and-evidence.md",
      ".agents/skills/monolith-refactor/SKILL.md",
    ]) {
      expect(pkg.files).toContain(requiredFile);
      expect(fs.existsSync(path.join(REPO_ROOT, requiredFile)), `missing ${requiredFile}`).toBe(true);
    }

    for (const entry of pkg.files) {
      expect(entry).not.toMatch(
        /(?:^|\/)(?:FASC-|PROGRESS\.md|ARCHITECTURE\.md|AGENTS\.md|fixtures(?:\/|$)|tests(?:\/|$)|fasc-defects)/i,
      );
    }

    expect(fs.existsSync(path.join(DIST_WASM_DIR, "tree-sitter-python.wasm"))).toBe(true);
    expect(fs.existsSync(path.join(DIST_WASM_DIR, "tree-sitter-go.wasm"))).toBe(true);

    // Compiled entrypoints must keep executable Node shebang
    expect(fs.readFileSync(DIST_CLI_ENTRY, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
    expect(fs.readFileSync(DIST_MCP_ENTRY, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
  });

  it("starts compiled cliEntry.js and mcpEntry.js cleanly from an external temp cwd with matching product version", async () => {
    const pkg = loadPackageManifest();
    const externalCwd = createTempDir("fasc-external-cwd-");
    const stateDir = createTempDir("fasc-external-state-");

    const cliVersion = execFileSync(process.execPath, [DIST_CLI_ENTRY, "--version"], {
      cwd: externalCwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    expect(cliVersion).toBe(pkg.version);

    const cliHelp = execFileSync(process.execPath, [DIST_CLI_ENTRY, "--help"], {
      cwd: externalCwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(cliHelp).toContain("Usage: fasc");
    expect(cliHelp).toContain("setup");
    expect(cliHelp).toContain("serve");

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
    env["FASC_STATE_DIR"] = stateDir;

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST_MCP_ENTRY],
      cwd: externalCwd,
      env,
      stderr: "pipe",
    });
    const client = new Client({ name: "external-cwd-client", version: "1.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toEqual({
        name: "fasc",
        version: pkg.version,
      });
      const listed = await client.listTools();
      expect(listed.tools.length).toBe(16);
    } finally {
      await client.close();
    }
  }, 60_000);
});
