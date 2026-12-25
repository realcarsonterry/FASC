import { parse as parseToml } from "smol-toml";
import { describe, expect, it } from "vitest";
import { planSafeTomlConfigMerge } from "../../../src/platform/config/index.js";

const DEFAULT_ENTRY = {
  command: "npx",
  args: ["-y", "fasc", "serve"],
} as const;

describe("platform/config/tomlConfigMerge — safe Codex config.toml editing", () => {
  it("creates a valid [mcp_servers.fasc] TOML file when none exists", () => {
    const plan = planSafeTomlConfigMerge(null, "fasc", DEFAULT_ENTRY, false);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.value.action).toBe("create");
    expect(plan.value.preservedServerCount).toBe(0);
    expect(plan.value.mergedContent).toBe(
      '[mcp_servers.fasc]\ncommand = "npx"\nargs = ["-y", "fasc", "serve"]\n',
    );
    expect(parseToml(plan.value.mergedContent as string)).toEqual({
      mcp_servers: {
        fasc: { command: "npx", args: ["-y", "fasc", "serve"] },
      },
    });
  });

  it("preserves unrelated keys, sections, comments, other MCP servers, and CRLF line endings on add", () => {
    const original = [
      "# Top-level Codex preferences",
      'model = "gpt-5-codex"',
      'approval_policy = "on-request"',
      "",
      "[profiles.fast]",
      'model = "o4-mini"',
      "",
      "# Existing HTTP MCP server",
      "[mcp_servers.openaiDeveloperDocs]",
      'url = "https://developers.openai.com/mcp"',
      "",
    ].join("\r\n");

    const plan = planSafeTomlConfigMerge(original, "fasc", DEFAULT_ENTRY, false);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.value.action).toBe("add");
    expect(plan.value.preservedServerCount).toBe(1);
    const merged = plan.value.mergedContent as string;
    expect(merged).toContain("# Top-level Codex preferences\r\n");
    expect(merged).toContain("# Existing HTTP MCP server\r\n");
    expect(merged).toContain('[profiles.fast]\r\nmodel = "o4-mini"');
    expect(merged).toContain('[mcp_servers.fasc]\r\ncommand = "npx"\r\nargs = ["-y", "fasc", "serve"]\r\n');

    const reparsed = parseToml(merged) as Record<string, unknown>;
    expect(reparsed["model"]).toBe("gpt-5-codex");
    expect(reparsed["profiles"]).toEqual({ fast: { model: "o4-mini" } });
    expect(reparsed["mcp_servers"]).toEqual({
      openaiDeveloperDocs: { url: "https://developers.openai.com/mcp" },
      fasc: { command: "npx", args: ["-y", "fasc", "serve"] },
    });

    // Idempotent second run produces action: "none"
    const second = planSafeTomlConfigMerge(merged, "fasc", DEFAULT_ENTRY, false);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.action).toBe("none");
      expect(second.value.mergedContent).toBeUndefined();
      expect(second.value.preservedServerCount).toBe(1);
    }
  });

  it("refuses differing existing [mcp_servers.fasc] unless overwriteExisting is true, then preserves comments & adjacent sections", () => {
    const original = [
      "# User Codex config",
      'model = "gpt-5-codex"',
      "",
      "# Custom prompt containing fake header inside multiline string",
      'instructions = """',
      "[mcp_servers.fasc]",
      'command = "decoy"',
      '"""',
      "",
      "[mcp_servers.fasc]",
      'command = "node"',
      'args = ["./local/mcpEntry.js"]',
      "",
      "[mcp_servers.fasc.env]",
      'LOG_LEVEL = "debug"',
      "",
      "# Comment belonging to next section (must survive overwrite)",
      "[mcp_servers.other]",
      'command = "uvx"',
      'args = ["other-mcp"]',
      "",
    ].join("\n");

    const blocked = planSafeTomlConfigMerge(original, "fasc", DEFAULT_ENTRY, false);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe("EXISTING_ENTRY_CONFLICT");
      expect(blocked.error.diff?.existingJson).toContain("./local/mcpEntry.js");
      expect(blocked.error.diff?.plannedJson).toContain("npx");
    }

    const overwritten = planSafeTomlConfigMerge(original, "fasc", DEFAULT_ENTRY, true);
    expect(overwritten.ok).toBe(true);
    if (!overwritten.ok) return;
    expect(overwritten.value.action).toBe("overwrite");
    expect(overwritten.value.preservedServerCount).toBe(1);
    const merged = overwritten.value.mergedContent as string;
    expect(merged).toContain("# Comment belonging to next section (must survive overwrite)");
    expect(merged).toContain('command = "decoy"');
    expect(merged).not.toContain("[mcp_servers.fasc.env]");

    const reparsed = parseToml(merged) as Record<string, unknown>;
    expect(reparsed["mcp_servers"]).toEqual({
      fasc: { command: "npx", args: ["-y", "fasc", "serve"] },
      other: { command: "uvx", args: ["other-mcp"] },
    });
  });

  it("quotes non-bare server names cleanly in TOML headers", () => {
    const plan = planSafeTomlConfigMerge(null, "my.fasc server", DEFAULT_ENTRY, false);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.value.mergedContent).toContain('[mcp_servers."my.fasc server"]');
    const reparsed = parseToml(plan.value.mergedContent as string) as Record<string, unknown>;
    expect((reparsed["mcp_servers"] as Record<string, unknown>)["my.fasc server"]).toEqual({
      command: "npx",
      args: ["-y", "fasc", "serve"],
    });
  });

  it("fails closed on malformed TOML, invalid mcp_servers schema, and unsafe inline tables", () => {
    const malformed = planSafeTomlConfigMerge("[mcp_servers.fasc\ncommand = ", "fasc", DEFAULT_ENTRY, false);
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.error.code).toBe("INVALID_TOML");
    }

    const badType = planSafeTomlConfigMerge('mcp_servers = "not-a-table"\n', "fasc", DEFAULT_ENTRY, false);
    expect(badType.ok).toBe(false);
    if (!badType.ok) {
      expect(badType.error.code).toBe("UNSUPPORTED_CONFIG_SCHEMA");
    }

    const inlineRoot = planSafeTomlConfigMerge(
      'mcp_servers = { other = { command = "echo", args = ["ok"] } }\n',
      "fasc",
      DEFAULT_ENTRY,
      false,
    );
    expect(inlineRoot.ok).toBe(false);
    if (!inlineRoot.ok) {
      expect(inlineRoot.error.code).toBe("UNSUPPORTED_CONFIG_SCHEMA");
    }

    const inlineEntry = planSafeTomlConfigMerge(
      '[mcp_servers]\nfasc = { command = "node", args = ["old.js"] }\n',
      "fasc",
      DEFAULT_ENTRY,
      true,
    );
    expect(inlineEntry.ok).toBe(false);
    if (!inlineEntry.ok) {
      expect(inlineEntry.error.code).toBe("UNSUPPORTED_CONFIG_SCHEMA");
    }
  });
});
