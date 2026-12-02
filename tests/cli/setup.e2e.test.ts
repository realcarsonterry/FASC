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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-mcp-setup-e2e-"));
  tempDirs.push(dir);
  return dir;
}

function resolveTscBin(): string {
  const pkgJsonPath = path.join(REPO_ROOT, "node_modules", "typescript", "package.json");
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
    bin: Record<string, string>;
  };
  const relativeBin = pkgJson.bin.tsc;
  if (!relativeBin) {
    throw new Error("Could not resolve local tsc binary.");
  }
  return path.join(REPO_ROOT, "node_modules", "typescript", relativeBin);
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
  if (!fs.existsSync(DIST_CLI_ENTRY)) {
    execFileSync(process.execPath, [resolveTscBin(), "-p", "tsconfig.build.json"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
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
  }, 20_000);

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
          "refact-mcp": { command: "node", args: ["./custom.js"] },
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
  }, 20_000);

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
  });
});
