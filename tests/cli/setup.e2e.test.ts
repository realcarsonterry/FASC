import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SetupClientReport } from "../../src/workflows/setup/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const DIST_CLI_ENTRY = path.join(REPO_ROOT, "dist", "composition", "cliEntry.js");

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-setup-e2e-"));
  tempDirs.push(dir);
  return dir;
}

interface CliExecutionResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCompiledCli(args: readonly string[]): CliExecutionResult {
  try {
    const stdout = execFileSync(process.execPath, [DIST_CLI_ENTRY, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      "stdout" in error &&
      "stderr" in error
    ) {
      const err = error as {
        status: number | null;
        stdout: string | Buffer;
        stderr: string | Buffer;
      };
      return {
        status: err.status ?? 1,
        stdout: String(err.stdout),
        stderr: String(err.stderr),
      };
    }
    throw error;
  }
}

beforeAll(() => {
  expect(fs.existsSync(DIST_CLI_ENTRY)).toBe(true);
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("CLI setup E2E (compiled dist/composition/cliEntry.js)", () => {
  it("performs strict zero-write dry-run, safe write with backup, and idempotent skip", () => {
    const root = createTempDir();
    const nestedDir = path.join(root, "does-not-exist-yet");
    const configPath = path.join(nestedDir, "mcp.json");

    const dryRun = runCompiledCli([
      "setup",
      "--client",
      "cursor",
      "--config-path",
      configPath,
      "--dry-run",
      "--json",
    ]);
    expect(dryRun.status, dryRun.stderr).toBe(0);
    expect(fs.existsSync(nestedDir)).toBe(false);
    expect(fs.existsSync(configPath)).toBe(false);
    const dryReport = JSON.parse(dryRun.stdout) as SetupClientReport;
    expect(dryReport.overallStatus).toBe("planned");
    expect(dryReport.items[0]?.status).toBe("planned");

    const firstWrite = runCompiledCli([
      "setup",
      "--client",
      "cursor",
      "--config-path",
      configPath,
      "--json",
    ]);
    expect(firstWrite.status, firstWrite.stderr).toBe(0);
    const writeReport = JSON.parse(firstWrite.stdout) as SetupClientReport;
    expect(writeReport.overallStatus).toBe("succeeded");
    expect(writeReport.items[0]?.status).toBe("written");
    expect(fs.existsSync(configPath)).toBe(true);

    const secondRun = runCompiledCli([
      "setup",
      "--client",
      "cursor",
      "--config-path",
      configPath,
      "--json",
    ]);
    expect(secondRun.status, secondRun.stderr).toBe(0);
    const skipReport = JSON.parse(secondRun.stdout) as SetupClientReport;
    expect(skipReport.overallStatus).toBe("succeeded");
    expect(skipReport.items[0]?.status).toBe("skipped");
  }, 30_000);

  it("refuses JSONC files and differing existing entries without silent overwrite", () => {
    const root = createTempDir();
    const jsoncPath = path.join(root, "jsonc.json");
    const jsoncOriginal = '{\n  // do not overwrite\n  "mcpServers": {}\n}\n';
    fs.writeFileSync(jsoncPath, jsoncOriginal, "utf8");

    const jsoncRes = runCompiledCli([
      "setup",
      "--client",
      "cursor",
      "--config-path",
      jsoncPath,
      "--json",
    ]);
    expect(jsoncRes.status).toBe(1);
    const jsoncReport = JSON.parse(jsoncRes.stdout) as SetupClientReport;
    expect(jsoncReport.items[0]?.error?.code).toBe("JSONC_UNSUPPORTED");
    expect(fs.readFileSync(jsoncPath, "utf8")).toBe(jsoncOriginal);
    expect(fs.readdirSync(root)).toEqual(["jsonc.json"]);

    const conflictPath = path.join(root, "conflict.json");
    const conflictOriginal = JSON.stringify(
      {
        mcpServers: {
          "fasc": { command: "node", args: ["./custom.js"] },
        },
      },
      null,
      2,
    );
    fs.writeFileSync(conflictPath, conflictOriginal, "utf8");

    const conflictRes = runCompiledCli([
      "setup",
      "--client",
      "cursor",
      "--config-path",
      conflictPath,
      "--json",
    ]);
    expect(conflictRes.status).toBe(1);
    const conflictReport = JSON.parse(conflictRes.stdout) as SetupClientReport;
    expect(conflictReport.items[0]?.error?.code).toBe("EXISTING_ENTRY_CONFLICT");
    expect(fs.readFileSync(conflictPath, "utf8")).toBe(conflictOriginal);

    const overwriteRes = runCompiledCli([
      "setup",
      "--client",
      "cursor",
      "--config-path",
      conflictPath,
      "--overwrite-existing",
      "--json",
    ]);
    expect(overwriteRes.status, overwriteRes.stderr).toBe(0);
    const overwriteReport = JSON.parse(overwriteRes.stdout) as SetupClientReport;
    expect(overwriteReport.items[0]?.status).toBe("written");
    expect(overwriteReport.items[0]?.backupPath).toBeDefined();
    expect(fs.existsSync(overwriteReport.items[0]?.backupPath as string)).toBe(true);
  }, 30_000);

  it("rejects --config-path combined with multiple --client flags as usage error", () => {
    const res = runCompiledCli([
      "setup",
      "--client",
      "cursor",
      "--client",
      "claude",
      "--config-path",
      "mcp.json",
    ]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("INVALID_ARGUMENTS");
  }, 15_000);

  it("supports codex TOML setup end-to-end (preview, preserve comments/sections, idempotent, conflict/overwrite, malformed refusal) and claude regression", () => {
    const root = createTempDir();
    const codexPath = path.join(root, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(codexPath), { recursive: true });
    const initialToml = [
      "# Keep my Codex comments",
      'model = "gpt-5-codex"',
      "",
      "[mcp_servers.existing]",
      'command = "uvx"',
      'args = ["existing-mcp"]',
      "",
    ].join("\n");
    fs.writeFileSync(codexPath, initialToml, "utf8");

    // 1) Dry-run writes zero files or backups
    const dryRun = runCompiledCli([
      "setup",
      "--client",
      "codex",
      "--config-path",
      codexPath,
      "--dry-run",
      "--json",
    ]);
    expect(dryRun.status, dryRun.stderr).toBe(0);
    const dryReport = JSON.parse(dryRun.stdout) as SetupClientReport;
    expect(dryReport.overallStatus).toBe("planned");
    expect(dryReport.items[0]?.action).toBe("add");
    expect(fs.readFileSync(codexPath, "utf8")).toBe(initialToml);
    expect(fs.readdirSync(path.dirname(codexPath))).toEqual(["config.toml"]);

    // 2) Real write creates backup and preserves comment + custom keys + other servers
    const firstWrite = runCompiledCli([
      "setup",
      "--client",
      "codex",
      "--config-path",
      codexPath,
      "--json",
    ]);
    expect(firstWrite.status, firstWrite.stderr).toBe(0);
    const writeReport = JSON.parse(firstWrite.stdout) as SetupClientReport;
    expect(writeReport.overallStatus).toBe("succeeded");
    expect(writeReport.items[0]?.status).toBe("written");
    expect(writeReport.items[0]?.preservedServerCount).toBe(1);
    expect(writeReport.items[0]?.backupPath).toBeDefined();
    expect(fs.readFileSync(writeReport.items[0]?.backupPath as string, "utf8")).toBe(initialToml);

    const writtenToml = fs.readFileSync(codexPath, "utf8");
    expect(writtenToml).toContain("# Keep my Codex comments");
    expect(writtenToml).toContain('model = "gpt-5-codex"');
    expect(writtenToml).toContain("[mcp_servers.existing]");
    expect(writtenToml).toContain("[mcp_servers.fasc]");

    // 3) Idempotent second run skips without writing another backup
    const filesBeforeSkip = fs.readdirSync(path.dirname(codexPath)).sort();
    const secondRun = runCompiledCli([
      "setup",
      "--client",
      "codex",
      "--config-path",
      codexPath,
      "--json",
    ]);
    expect(secondRun.status, secondRun.stderr).toBe(0);
    const skipReport = JSON.parse(secondRun.stdout) as SetupClientReport;
    expect(skipReport.items[0]?.status).toBe("skipped");
    expect(fs.readdirSync(path.dirname(codexPath)).sort()).toEqual(filesBeforeSkip);

    // 4) Conflict refusal then --overwrite-existing
    const customToml = '[mcp_servers.fasc]\ncommand = "node"\nargs = ["./custom.js"]\n';
    const conflictPath = path.join(root, "conflict.toml");
    fs.writeFileSync(conflictPath, customToml, "utf8");

    const conflictRes = runCompiledCli([
      "setup",
      "--client",
      "codex",
      "--config-path",
      conflictPath,
      "--json",
    ]);
    expect(conflictRes.status).toBe(1);
    const conflictReport = JSON.parse(conflictRes.stdout) as SetupClientReport;
    expect(conflictReport.items[0]?.error?.code).toBe("EXISTING_ENTRY_CONFLICT");
    expect(fs.readFileSync(conflictPath, "utf8")).toBe(customToml);

    const overwriteRes = runCompiledCli([
      "setup",
      "--client",
      "codex",
      "--config-path",
      conflictPath,
      "--overwrite-existing",
      "--json",
    ]);
    expect(overwriteRes.status, overwriteRes.stderr).toBe(0);
    const overwriteReport = JSON.parse(overwriteRes.stdout) as SetupClientReport;
    expect(overwriteReport.items[0]?.action).toBe("overwrite");
    expect(overwriteReport.items[0]?.backupPath).toBeDefined();

    // 5) Malformed TOML fails closed without touching file
    const badTomlPath = path.join(root, "bad.toml");
    const badToml = "[mcp_servers.fasc\ncommand = ";
    fs.writeFileSync(badTomlPath, badToml, "utf8");
    const badRes = runCompiledCli([
      "setup",
      "--client",
      "codex",
      "--config-path",
      badTomlPath,
      "--json",
    ]);
    expect(badRes.status).toBe(1);
    const badReport = JSON.parse(badRes.stdout) as SetupClientReport;
    expect(badReport.items[0]?.error?.code).toBe("INVALID_TOML");
    expect(badReport.items[0]?.manualInstructions).toContain("[mcp_servers.fasc]");
    expect(fs.readFileSync(badTomlPath, "utf8")).toBe(badToml);

    // 6) Claude JSON regression in isolated temp dir
    const claudePath = path.join(root, "claude_desktop_config.json");
    const claudeOriginal = JSON.stringify(
      { customPref: true, mcpServers: { notes: { command: "node", args: ["notes.js"] } } },
      null,
      2,
    );
    fs.writeFileSync(claudePath, claudeOriginal, "utf8");
    const claudeWrite = runCompiledCli([
      "setup",
      "--client",
      "claude",
      "--config-path",
      claudePath,
      "--json",
    ]);
    expect(claudeWrite.status, claudeWrite.stderr).toBe(0);
    const claudeSaved = JSON.parse(fs.readFileSync(claudePath, "utf8")) as Record<string, unknown>;
    expect(claudeSaved["customPref"]).toBe(true);
    expect(
      Object.keys(claudeSaved["mcpServers"] as Record<string, unknown>).sort(),
    ).toEqual(["fasc", "notes"]);
  }, 45_000);
});
