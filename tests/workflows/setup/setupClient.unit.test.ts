import { describe, expect, it } from "vitest";
import { planSafeTomlConfigMerge } from "../../../src/platform/config/index.js";
import { err, ok } from "../../../src/shared/result.js";
import type { Result } from "../../../src/shared/result.js";
import {
  DEFAULT_MCP_SERVER_ENTRY,
  DEFAULT_MCP_SERVER_NAME,
  VERIFIED_SETUP_CLIENTS,
  detectJsoncFeatures,
  runSetupClient,
} from "../../../src/workflows/setup/index.js";
import type {
  ClientConfigStoreError,
  ClientConfigStorePort,
  McpServerConfigEntry,
  StoredConfigFile,
  StoredConfigWriteReceipt,
  TomlMergePortError,
  TomlMergePortPlan,
  VerifiedSetupClient,
} from "../../../src/workflows/setup/index.js";

class FakeClientConfigStore implements ClientConfigStorePort {
  public readonly files = new Map<string, string>();
  public readonly defaultPaths = new Map<VerifiedSetupClient, Result<string, ClientConfigStoreError>>();
  public readonly writeCalls: Array<{ readonly configPath: string; readonly content: string }> = [];
  public tomlMergeCalls = 0;
  public failNextWrite = false;

  constructor() {
    this.defaultPaths.set("cursor", ok("/home/tester/.cursor/mcp.json"));
    this.defaultPaths.set(
      "claude",
      ok("/home/tester/Library/Application Support/Claude/claude_desktop_config.json"),
    );
    this.defaultPaths.set("codex", ok("/home/tester/.codex/config.toml"));
  }

  resolveDefaultConfigPath(client: VerifiedSetupClient): Result<string, ClientConfigStoreError> {
    const entry = this.defaultPaths.get(client);
    if (entry !== undefined) {
      return entry;
    }
    return err({
      code: "DEFAULT_PATH_UNAVAILABLE",
      message: `No default path for ${client}`,
    });
  }

  readConfigFile(configPath: string): Result<StoredConfigFile | null, ClientConfigStoreError> {
    const content = this.files.get(configPath);
    if (content === undefined) {
      return ok(null);
    }
    return ok({ resolvedPath: configPath, content });
  }

  planTomlConfigMerge(
    rawContent: string | null,
    serverName: string,
    serverEntry: McpServerConfigEntry,
    overwriteExisting: boolean,
  ): Result<TomlMergePortPlan, TomlMergePortError> {
    this.tomlMergeCalls += 1;
    return planSafeTomlConfigMerge(rawContent, serverName, serverEntry, overwriteExisting);
  }

  backupAndWriteAtomically(
    configPath: string,
    content: string,
  ): Result<StoredConfigWriteReceipt, ClientConfigStoreError> {
    this.writeCalls.push({ configPath, content });
    if (this.failNextWrite) {
      this.failNextWrite = false;
      return err({ code: "CONFIG_WRITE_ERROR", message: "Simulated disk write failure." });
    }
    const hadExisting = this.files.has(configPath);
    this.files.set(configPath, content);
    return ok(
      hadExisting
        ? { resolvedPath: configPath, backupPath: `${configPath}.bak.test` }
        : { resolvedPath: configPath },
    );
  }
}

describe("workflows/setup — safe client config merge and multi-target reporting", () => {
  it("never calls backupAndWriteAtomically in dry-run mode and reports planned", () => {
    const store = new FakeClientConfigStore();
    const report = runSetupClient(store, {
      targets: [{ client: "cursor" }],
      dryRun: true,
    });

    expect(report.overallStatus).toBe("planned");
    expect(report.counts).toEqual({ planned: 1, written: 0, skipped: 0, failed: 0 });
    expect(report.items[0]?.status).toBe("planned");
    expect(report.items[0]?.action).toBe("create");
    expect(store.writeCalls).toHaveLength(0);
  });

  it("preserves unrelated keys, other MCP servers, and URLs containing // without false JSONC rejection", () => {
    const store = new FakeClientConfigStore();
    const configPath = "/home/tester/.cursor/mcp.json";
    const original = JSON.stringify(
      {
        theme: "dark",
        notes: "keep /* literal */ and trailing, } inside string",
        mcpServers: {
          remoteDocs: {
            url: "https://example.com/mcp",
            sse: "http://localhost:8080/sse",
            note: "escaped \\\" // quote",
          },
        },
      },
      null,
      2,
    );
    store.files.set(configPath, original);

    const jsonc = detectJsoncFeatures(original);
    expect(jsonc).toEqual({
      hasLineComment: false,
      hasBlockComment: false,
      hasTrailingComma: false,
    });

    const report = runSetupClient(store, {
      targets: [{ client: "cursor" }],
      dryRun: false,
    });

    expect(report.overallStatus).toBe("succeeded");
    expect(report.items[0]?.status).toBe("written");
    expect(report.items[0]?.action).toBe("add");
    expect(report.items[0]?.preservedServerCount).toBe(1);
    expect(report.items[0]?.backupPath).toBe(`${configPath}.bak.test`);

    const saved = JSON.parse(store.files.get(configPath) as string) as Record<string, unknown>;
    expect(saved["theme"]).toBe("dark");
    expect(saved["notes"]).toBe("keep /* literal */ and trailing, } inside string");
    const servers = saved["mcpServers"] as Record<string, unknown>;
    expect(servers["remoteDocs"]).toEqual({
      url: "https://example.com/mcp",
      sse: "http://localhost:8080/sse",
      note: 'escaped \\" // quote',
    });
    expect(servers[DEFAULT_MCP_SERVER_NAME]).toEqual(DEFAULT_MCP_SERVER_ENTRY);
  });

  it("rejects real JSONC (line comments, block comments, trailing commas) without writing", () => {
    const cases = [
      '{\n  // user comment\n  "mcpServers": {}\n}\n',
      '{\n  /* block comment */\n  "mcpServers": {}\n}\n',
      '{\n  "mcpServers": {\n    "other": { "command": "node" },\n  }\n}\n',
    ];

    for (const jsoncText of cases) {
      const store = new FakeClientConfigStore();
      store.files.set("/tmp/mcp.json", jsoncText);
      const report = runSetupClient(store, {
        targets: [{ client: "cursor", configPath: "/tmp/mcp.json" }],
        dryRun: false,
      });

      expect(report.overallStatus).toBe("failed");
      expect(report.items[0]?.status).toBe("failed");
      expect(report.items[0]?.error?.code).toBe("JSONC_UNSUPPORTED");
      expect(report.items[0]?.manualInstructions).toContain("mcpServers");
      expect(store.writeCalls).toHaveLength(0);
    }
  });

  it("refuses to silently overwrite a differing existing fasc entry unless overwriteExisting is true", () => {
    const store = new FakeClientConfigStore();
    const configPath = "/home/tester/.cursor/mcp.json";
    store.files.set(
      configPath,
      JSON.stringify(
        {
          mcpServers: {
            other: { command: "echo", args: ["ok"] },
            "fasc": { command: "node", args: ["/custom/local/dist/mcpEntry.js"] },
          },
        },
        null,
        2,
      ),
    );

    const blocked = runSetupClient(store, {
      targets: [{ client: "cursor" }],
      dryRun: false,
    });
    expect(blocked.overallStatus).toBe("failed");
    expect(blocked.items[0]?.status).toBe("failed");
    expect(blocked.items[0]?.error?.code).toBe("EXISTING_ENTRY_CONFLICT");
    expect(blocked.items[0]?.error?.diff?.existingJson).toContain("/custom/local/dist/mcpEntry.js");
    expect(blocked.items[0]?.error?.diff?.plannedJson).toContain("npx");
    expect(store.writeCalls).toHaveLength(0);

    const overwritten = runSetupClient(store, {
      targets: [{ client: "cursor" }],
      dryRun: false,
      overwriteExisting: true,
    });
    expect(overwritten.overallStatus).toBe("succeeded");
    expect(overwritten.items[0]?.status).toBe("written");
    expect(overwritten.items[0]?.action).toBe("overwrite");
    expect(overwritten.items[0]?.preservedServerCount).toBe(1);
    expect(store.writeCalls).toHaveLength(1);

    const idempotent = runSetupClient(store, {
      targets: [{ client: "cursor" }],
      dryRun: false,
    });
    expect(idempotent.overallStatus).toBe("succeeded");
    expect(idempotent.items[0]?.status).toBe("skipped");
    expect(store.writeCalls).toHaveLength(1);
  });

  it("rejects unverified clients, malformed JSON, and invalid schemas with manual instructions", () => {
    const store = new FakeClientConfigStore();
    store.files.set("/tmp/bad.json", "{ broken");
    store.files.set("/tmp/array.json", "[]");
    store.files.set("/tmp/bad-servers.json", '{"mcpServers": "not-an-object"}');

    const report = runSetupClient(store, {
      targets: [
        { client: "unknown-ide" },
        { client: "cursor", configPath: "/tmp/bad.json" },
        { client: "cursor", configPath: "/tmp/array.json" },
        { client: "cursor", configPath: "/tmp/bad-servers.json" },
      ],
      dryRun: false,
    });

    expect(report.overallStatus).toBe("failed");
    expect(report.counts).toEqual({ planned: 0, written: 0, skipped: 0, failed: 4 });
    expect(report.items.map((item) => item.error?.code)).toEqual([
      "UNSUPPORTED_CLIENT",
      "INVALID_JSON",
      "UNSUPPORTED_CONFIG_SCHEMA",
      "UNSUPPORTED_CONFIG_SCHEMA",
    ]);
    for (const item of report.items) {
      expect(item.manualInstructions).toContain("fasc");
    }
    expect(store.writeCalls).toHaveLength(0);
  });

  it("accurately reports partial_failure across multi-target runs without masking failures", () => {
    const store = new FakeClientConfigStore();
    store.defaultPaths.set(
      "claude",
      err({
        code: "DEFAULT_PATH_UNAVAILABLE",
        message: "Claude Desktop has no verified default config path on platform 'linux'.",
      }),
    );

    const report = runSetupClient(store, {
      targets: [{ client: "cursor" }, { client: "claude" }],
      dryRun: false,
    });

    expect(report.overallStatus).toBe("partial_failure");
    expect(report.counts).toEqual({ planned: 0, written: 1, skipped: 0, failed: 1 });
    expect(report.items[0]?.status).toBe("written");
    expect(report.items[1]?.status).toBe("failed");
    expect(report.items[1]?.error?.code).toBe("DEFAULT_PATH_UNAVAILABLE");
  });

  it("routes codex exclusively through TOML merge (never jsonMerge), supports dry-run/add/idempotent/conflict/invalid-toml", () => {
    expect(VERIFIED_SETUP_CLIENTS).toEqual(["claude", "cursor", "codex"]);

    const store = new FakeClientConfigStore();
    const codexPath = "/home/tester/.codex/config.toml";
    const initialToml = [
      "# Codex user comment",
      'model = "gpt-5-codex"',
      "",
      "[mcp_servers.docs]",
      'url = "https://developers.openai.com/mcp"',
      "",
    ].join("\n");
    store.files.set(codexPath, initialToml);

    const preview = runSetupClient(store, {
      targets: [{ client: "codex" }],
      dryRun: true,
    });
    expect(preview.overallStatus).toBe("planned");
    expect(preview.items[0]?.status).toBe("planned");
    expect(preview.items[0]?.action).toBe("add");
    expect(preview.items[0]?.summary).toContain("[mcp_servers.fasc]");
    expect(store.writeCalls).toHaveLength(0);
    expect(store.tomlMergeCalls).toBe(1);

    const written = runSetupClient(store, {
      targets: [{ client: "codex" }],
      dryRun: false,
    });
    expect(written.overallStatus).toBe("succeeded");
    expect(written.items[0]?.status).toBe("written");
    expect(written.items[0]?.preservedServerCount).toBe(1);
    expect(store.files.get(codexPath)).toContain("# Codex user comment");
    expect(store.files.get(codexPath)).toContain("[mcp_servers.fasc]");
    expect(store.writeCalls).toHaveLength(1);

    const idempotent = runSetupClient(store, {
      targets: [{ client: "codex" }],
      dryRun: false,
    });
    expect(idempotent.overallStatus).toBe("succeeded");
    expect(idempotent.items[0]?.status).toBe("skipped");
    expect(store.writeCalls).toHaveLength(1);

    // Malformed TOML fails closed with INVALID_TOML and TOML manual snippet (not JSON)
    store.files.set("/tmp/broken.toml", "[mcp_servers.fasc\ncommand = ");
    const badToml = runSetupClient(store, {
      targets: [{ client: "codex", configPath: "/tmp/broken.toml" }],
      dryRun: false,
    });
    expect(badToml.overallStatus).toBe("failed");
    expect(badToml.items[0]?.error?.code).toBe("INVALID_TOML");
    expect(badToml.items[0]?.manualInstructions).toContain("[mcp_servers.fasc]");
    expect(badToml.items[0]?.manualInstructions).not.toContain('"mcpServers"');
  });
});
