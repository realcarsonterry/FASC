import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, "package.json");
const DIST_MCP_ENTRY = path.join(REPO_ROOT, "dist", "composition", "mcpEntry.js");
const DIST_CLI_ENTRY = path.join(REPO_ROOT, "dist", "composition", "cliEntry.js");

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function readExpectedProductVersion(): string {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, "utf8")) as { readonly version: string };
  return pkg.version;
}

interface StdioFixture {
  readonly outer: string;
  readonly repoDir: string;
  readonly stateDir: string;
  readonly lockDir: string;
  readonly execMarkerPath: string;
  readonly initialSha: string;
}

function createStdioFixture(): StdioFixture {
  const outer = createTempDir("fasc-stdio-u05-");
  const repoDir = path.join(outer, "repo");
  const stateDir = path.join(outer, "state");
  const lockDir = path.join(outer, "locks");
  const execMarkerPath = path.join(outer, "test-executed.marker");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(lockDir, { recursive: true });

  const markerLiteral = JSON.stringify(execMarkerPath);
  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "fasc-stdio-u05-fixture",
        version: "1.0.0",
        type: "module",
        scripts: {
          test: "node --test test/app.test.mjs",
        },
      },
      null,
      2,
    ),
    "tsconfig.json": JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowImportingTsExtensions: true,
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "src/index.ts": [
      'export { formatReceipt } from "./service.ts";',
      "export function publicContractEntry(code: string): string {",
      '  return `API:${code}`;',
      "}",
      "",
    ].join("\n"),
    "src/service.ts": [
      "export function computeTax(amount: number): number {",
      "  return Math.round(amount * 0.1);",
      "}",
      "",
      "export function formatReceipt(amount: number): string {",
      "  const tax = computeTax(amount);",
      "  return `${String(amount)}+${String(tax)}`;",
      "}",
      "",
    ].join("\n"),
    "src/dynamicPlugin.ts": [
      "export async function loadPlugin(specifier: string): Promise<unknown> {",
      "  return import(specifier);",
      "}",
      "",
    ].join("\n"),
    "test/app.test.mjs": [
      'import assert from "node:assert/strict";',
      'import fs from "node:fs";',
      'import test from "node:test";',
      'import { formatReceipt, publicContractEntry } from "../src/index.ts";',
      "",
      'test("records test execution marker and emits noisy stdout", () => {',
      `  fs.writeFileSync(${markerLiteral}, "ran", "utf8");`,
      "  for (let i = 0; i < 40; i += 1) {",
      '    console.log(`NOISY_TEST_LINE_${i} {"not":"jsonrpc"}`);',
      "  }",
      '  assert.equal(formatReceipt(100), "100+10");',
      '  assert.equal(publicContractEntry("OK"), "API:OK");',
      "});",
      "",
    ].join("\n"),
  };

  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["config", "user.name", "Fasc Stdio E2E"]);
  runGit(repoDir, ["config", "user.email", "stdio-e2e@fasc.local"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial stdio fixture"]);
  const initialSha = runGit(repoDir, ["rev-parse", "HEAD"]);

  return { outer, repoDir, stateDir, lockDir, execMarkerPath, initialSha };
}

function buildChildEnv(fixture: StdioFixture): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) {
      env[k] = v;
    }
  }
  env["FASC_STATE_DIR"] = fixture.stateDir;
  env["FASC_LOCK_COORDINATION_DIR"] = fixture.lockDir;
  return env;
}

interface StdioSession {
  readonly client: Client;
  readonly protocolErrors: readonly Error[];
  readonly getStderr: () => string;
  readonly close: () => Promise<void>;
}

async function openStdioMcpSession(fixture: StdioFixture): Promise<StdioSession> {
  const protocolErrors: Error[] = [];
  let stderrBuffer = "";

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [DIST_MCP_ENTRY],
    cwd: fixture.outer,
    env: buildChildEnv(fixture),
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk: Buffer | string) => {
    stderrBuffer += String(chunk);
  });
  transport.onerror = (error: Error) => {
    protocolErrors.push(error);
  };

  const client = new Client({ name: "u05-stdio-client", version: "1.0.0" });
  await client.connect(transport);
  return {
    client,
    protocolErrors,
    getStderr: () => stderrBuffer,
    close: async () => {
      await client.close();
    },
  };
}

function extractText(result: unknown): string {
  const content = (result as { readonly content?: unknown }).content as
    | readonly { readonly type: string; readonly text?: string }[]
    | undefined;
  expect(Array.isArray(content)).toBe(true);
  expect(content?.[0]?.type).toBe("text");
  return content?.[0]?.text ?? "";
}

function parseJsonResult<T>(result: unknown): T {
  return JSON.parse(extractText(result)) as T;
}

function runCompiledCliJson<T>(
  fixture: StdioFixture,
  args: readonly string[],
): { readonly exitCode: number; readonly stdout: string; readonly stderr: string; readonly json?: T } {
  try {
    const stdout = execFileSync(process.execPath, [DIST_CLI_ENTRY, ...args], {
      cwd: fixture.outer,
      env: buildChildEnv(fixture),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { exitCode: 0, stdout, stderr: "", json: JSON.parse(stdout) as T };
  } catch (error: unknown) {
    const err = error as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
    const stdout = String(err.stdout ?? "");
    const stderr = String(err.stderr ?? "");
    let json: T | undefined;
    try {
      json = JSON.parse(stdout) as T;
    } catch {
      json = undefined;
    }
    return { exitCode: err.status ?? 1, stdout, stderr, ...(json !== undefined ? { json } : {}) };
  }
}

beforeAll(() => {
  expect(fs.existsSync(DIST_MCP_ENTRY)).toBe(true);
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

describe("real stdio MCP full-chain protocol E2E (34.5 / U-05 protocol)", () => {
  it("verifies handshake version, dynamic tools/list, full read-only chain, error surfaces, CLI/MCP parity, and zero unauthorized execution", async () => {
    const fixture = createStdioFixture();
    const expectedVersion = readExpectedProductVersion();
    const session = await openStdioMcpSession(fixture);
    const exercisedTools = new Set<string>();

    const callTracked = async (name: string, args: Record<string, unknown>) => {
      exercisedTools.add(name);
      return session.client.callTool({ name, arguments: args });
    };

    try {
      // 1) Handshake & product version parity with package.json
      expect(session.client.getServerVersion()).toEqual({
        name: "fasc",
        version: expectedVersion,
      });

      // 2) Dynamic tools/list enumeration
      const listed = await session.client.listTools();
      const allListedToolNames = listed.tools.map((tool) => tool.name).sort();
      expect(allListedToolNames.length).toBeGreaterThanOrEqual(16);
      for (const tool of listed.tools) {
        expect(tool.inputSchema.type).toBe("object");
        expect(tool.description?.length).toBeGreaterThan(20);
      }

      // 3) Parameter validation errors: SDK -32602 vs structured INVALID_ARGUMENTS (R1v-03 included)
      const sdkRejectedPatch = await callTracked("apply_verified_patch", {
        workspacePath: fixture.repoDir,
        operations: [{ kind: "replace_full", path: "src/service.ts" }],
        dryRun: true,
      });
      expect(sdkRejectedPatch.isError).toBe(true);
      expect(extractText(sdkRejectedPatch)).toContain("MCP error -32602");

      const internalRejectedPatch = await callTracked("apply_verified_patch", {
        workspacePath: "   ",
        operations: [{ kind: "create", path: "src/x.ts", content: "export const x = 1;\n" }],
        dryRun: true,
      });
      expect(internalRejectedPatch.isError).toBe(true);
      const internalPatchPayload = parseJsonResult<{
        readonly error: { readonly code: string };
        readonly issues: readonly { readonly pointer: string }[];
      }>(internalRejectedPatch);
      expect(internalPatchPayload.error.code).toBe("INVALID_ARGUMENTS");
      expect(internalPatchPayload.issues[0]?.pointer).toBe("/workspacePath");

      // get_patch_fingerprint 3-tier error surface over real stdio
      const fpSdkRejected = await callTracked("get_patch_fingerprint", {
        workspacePath: fixture.repoDir,
      });
      expect(fpSdkRejected.isError).toBe(true);
      expect(extractText(fpSdkRejected)).toContain("MCP error -32602");

      const fpBlank = await callTracked("get_patch_fingerprint", {
        workspacePath: fixture.repoDir,
        filePath: "   ",
      });
      expect(fpBlank.isError).toBe(true);
      const fpBlankPayload = parseJsonResult<{
        readonly error: { readonly code: string };
        readonly issues: readonly { readonly pointer: string }[];
      }>(fpBlank);
      expect(fpBlankPayload.error.code).toBe("INVALID_ARGUMENTS");
      expect(fpBlankPayload.issues[0]?.pointer).toBe("/filePath");

      const fpEscape = await callTracked("get_patch_fingerprint", {
        workspacePath: fixture.repoDir,
        filePath: "../outside.ts",
      });
      expect(fpEscape.isError).toBe(true);
      expect(parseJsonResult<{ readonly error: { readonly code: string } }>(fpEscape).error.code).toBe(
        "INVALID_FILE_PATH",
      );

      // 4) Full read-only chain over real stdio
      const opened = parseJsonResult<{ readonly status: string; readonly workspace: { readonly revision: { readonly value: string } } }>(
        await callTracked("open_workspace", { workspacePath: fixture.repoDir, explainGates: true }),
      );
      expect(opened.status).toBe("healthy");
      expect(opened.workspace.revision.value).toBe(fixture.initialSha);

      const discovered = parseJsonResult<{ readonly projects: readonly { readonly id: string }[] }>(
        await callTracked("discover_workspace", { workspacePath: fixture.repoDir }),
      );
      expect(discovered.projects.length).toBeGreaterThanOrEqual(1);

      const summary1 = parseJsonResult<{ readonly cached: boolean; readonly summary: { readonly fileCount: number } }>(
        await callTracked("get_dependency_summary", { workspacePath: fixture.repoDir }),
      );
      expect(summary1.cached).toBe(false);
      expect(summary1.summary.fileCount).toBe(3);

      const summary2 = parseJsonResult<{ readonly cached: boolean }>(
        await callTracked("get_dependency_summary", { workspacePath: fixture.repoDir }),
      );
      expect(summary2.cached).toBe(true);

      const assessed = parseJsonResult<{ readonly evolution: { readonly available: boolean } }>(
        await callTracked("assess_architecture", { workspacePath: fixture.repoDir }),
      );
      expect(assessed.evolution.available).toBe(true);

      const symbols = parseJsonResult<{
        readonly symbols: { readonly items: readonly { readonly name: string; readonly symbolId: string }[] };
      }>(await callTracked("list_symbols", { workspacePath: fixture.repoDir, file: "src/service.ts" }));
      const computeTax = symbols.symbols.items.find((item) => item.name === "computeTax");
      expect(computeTax).toBeDefined();

      const refs = parseJsonResult<{ readonly references: { readonly total: number } }>(
        await callTracked("find_references", {
          workspacePath: fixture.repoDir,
          symbolId: computeTax!.symbolId,
          includeDeclaration: true,
        }),
      );
      expect(refs.references.total).toBeGreaterThanOrEqual(2);

      const unknowns = parseJsonResult<{ readonly total: number }>(
        await callTracked("list_unknowns", { workspacePath: fixture.repoDir, severity: "blocking" }),
      );
      expect(unknowns.total).toBe(1);

      const plan = parseJsonResult<{ readonly plan: { readonly blockedFiles: readonly { readonly file: string }[] } }>(
        await callTracked("generate_refactor_plan", { workspacePath: fixture.repoDir }),
      );
      expect(plan.plan.blockedFiles.some((item) => item.file === "src/dynamicPlugin.ts")).toBe(true);

      const slice = parseJsonResult<{ readonly slice: { readonly file: string } }>(
        await callTracked("get_refactor_slice", { workspacePath: fixture.repoDir, file: "src/service.ts" }),
      );
      expect(slice.slice.file).toBe("src/service.ts");

      const contract = parseJsonResult<{ readonly contract: { readonly contract: string }; readonly validation: { readonly ok: boolean } }>(
        await callTracked("describe_patch_contract", {
          candidateOperations: [{ kind: "replace_full", path: "src/service.ts" }],
        }),
      );
      expect(contract.contract.contract).toBe("fasc.patch");
      expect(contract.validation.ok).toBe(false);

      const fpService = parseJsonResult<{ readonly exists: boolean; readonly fingerprint: string }>(
        await callTracked("get_patch_fingerprint", { workspacePath: fixture.repoDir, filePath: "src/service.ts" }),
      );
      expect(fpService.exists).toBe(true);

      const status = parseJsonResult<{ readonly inventory: { readonly lockStatus: { readonly status: string } } }>(
        await callTracked("sandbox_maintenance", { workspacePath: fixture.repoDir, action: "status" }),
      );
      expect(status.inventory.lockStatus.status).toBe("unlocked");

      // 5) CLI vs MCP parity checks
      const cliFp = runCompiledCliJson<{ readonly fingerprint: string }>(fixture, [
        "patch",
        "fingerprint",
        fixture.repoDir,
        "src/service.ts",
        "--json",
      ]);
      expect(cliFp.exitCode).toBe(0);
      expect(cliFp.json?.fingerprint).toBe(fpService.fingerprint);

      const cliAnalyze = runCompiledCliJson<{ readonly dependencyGraph: { readonly summary: { readonly fileCount: number } } }>(
        fixture,
        ["analyze", fixture.repoDir, "--json"],
      );
      expect(cliAnalyze.exitCode).toBe(0);
      expect(cliAnalyze.json?.dependencyGraph.summary.fileCount).toBe(summary1.summary.fileCount);

      // 6) Zero unauthorized target test executions and zero protocol errors
      expect(fs.existsSync(fixture.execMarkerPath)).toBe(false);
      expect(session.protocolErrors).toHaveLength(0);
      expect(exercisedTools.size).toBeGreaterThanOrEqual(13);
    } finally {
      await session.close();
    }
  }, 90_000);

  it("exercises approval rejection, dry-run, commits, destructive rollback, cache invalidation, and restart persistence over stdio covering all 16 tools", async () => {
    const fixture = createStdioFixture();
    const exercisedTools = new Set<string>();
    const session1 = await openStdioMcpSession(fixture);

    const callOn = async (client: Client, name: string, args: Record<string, unknown>) => {
      exercisedTools.add(name);
      return client.callTool({ name, arguments: args });
    };

    let committedPatchEvidenceId = "";
    let listedNames: string[] = [];

    try {
      const listed = await session1.client.listTools();
      listedNames = listed.tools.map((tool) => tool.name).sort();

      // Cover read-only tools briefly to keep full-tool accounting self-contained in this suite
      await callOn(session1.client, "open_workspace", { workspacePath: fixture.repoDir });
      await callOn(session1.client, "discover_workspace", { workspacePath: fixture.repoDir });
      await callOn(session1.client, "assess_architecture", { workspacePath: fixture.repoDir });
      const syms = parseJsonResult<{
        readonly symbols: { readonly items: readonly { readonly name: string; readonly symbolId: string }[] };
      }>(await callOn(session1.client, "list_symbols", { workspacePath: fixture.repoDir, file: "src/service.ts" }));
      const computeTax = syms.symbols.items.find((item) => item.name === "computeTax")!;
      await callOn(session1.client, "find_references", {
        workspacePath: fixture.repoDir,
        symbolId: computeTax.symbolId,
      });
      await callOn(session1.client, "list_unknowns", { workspacePath: fixture.repoDir });
      await callOn(session1.client, "generate_refactor_plan", { workspacePath: fixture.repoDir });
      await callOn(session1.client, "get_refactor_slice", { workspacePath: fixture.repoDir, file: "src/service.ts" });
      await callOn(session1.client, "describe_patch_contract", {});

      // 1) Approval rejection (deleting risky file with dynamic import without human approval)
      const dynFp = parseJsonResult<{ readonly fingerprint: string }>(
        await callOn(session1.client, "get_patch_fingerprint", {
          workspacePath: fixture.repoDir,
          filePath: "src/dynamicPlugin.ts",
        }),
      );
      const approvalBlockedRaw = await callOn(session1.client, "apply_verified_patch", {
        workspacePath: fixture.repoDir,
        operations: [
          {
            kind: "delete",
            path: "src/dynamicPlugin.ts",
            expectedBeforeFingerprint: dynFp.fingerprint,
          },
        ],
        policy: { allowDeleteFiles: true },
      });
      expect(approvalBlockedRaw.isError).toBe(true);
      const approvalBlocked = parseJsonResult<{
        readonly status: string;
        readonly reason: { readonly code: string };
        readonly approvalRequest?: { readonly autoApproved: boolean };
      }>(approvalBlockedRaw);
      expect(approvalBlocked.status).toBe("blocked");
      expect(approvalBlocked.reason.code).toBe("HUMAN_APPROVAL_REQUIRED");
      expect(approvalBlocked.approvalRequest?.autoApproved).toBe(false);
      expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(fixture.initialSha);

      // 2) Dry-run parity between CLI and MCP (zero writes, zero unauthorized test execution)
      const createOp = {
        kind: "create" as const,
        path: "src/helper.ts",
        content: "export function formatTag(label: string): string {\n  return `[${label}]`;\n}\n",
      };
      const patchDryRun = parseJsonResult<{ readonly status: string; readonly plan: { readonly touchedFiles: readonly string[] } }>(
        await callOn(session1.client, "apply_verified_patch", {
          workspacePath: fixture.repoDir,
          operations: [createOp],
          dryRun: true,
        }),
      );
      expect(patchDryRun.status).toBe("dry_run_ready");
      expect(patchDryRun.plan.touchedFiles).toEqual(["src/helper.ts"]);

      const patchFile = path.join(fixture.outer, "create-helper.json");
      fs.writeFileSync(patchFile, JSON.stringify({ operations: [createOp] }, null, 2), "utf8");
      const cliDryRun = runCompiledCliJson<{ readonly status: string; readonly plan: { readonly touchedFiles: readonly string[] } }>(
        fixture,
        ["refactor", "patch", fixture.repoDir, "--patch-file", patchFile, "--dry-run", "--json"],
      );
      expect(cliDryRun.exitCode).toBe(0);
      expect(cliDryRun.json?.status).toBe(patchDryRun.status);
      expect(cliDryRun.json?.plan.touchedFiles).toEqual(patchDryRun.plan.touchedFiles);
      expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(fixture.initialSha);
      expect(fs.existsSync(fixture.execMarkerPath)).toBe(false);

      // 3) Unauthorized write attempt is rejected with zero test execution, then authorized write commits & invalidates cache
      const unauthorizedWriteRaw = await callOn(session1.client, "apply_verified_patch", {
        workspacePath: fixture.repoDir,
        operations: [createOp],
      });
      expect(unauthorizedWriteRaw.isError).toBe(true);
      const unauthorizedWrite = parseJsonResult<{ readonly status: string }>(unauthorizedWriteRaw);
      expect(unauthorizedWrite.status).toBe("rolled_back");
      expect(fs.existsSync(fixture.execMarkerPath)).toBe(false);
      expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(fixture.initialSha);

      // Warm read cache -> authorized write commit (runs noisy tests) -> cache invalidated
      await callOn(session1.client, "get_dependency_summary", { workspacePath: fixture.repoDir });
      const warmHit = parseJsonResult<{ readonly cached: boolean }>(
        await callOn(session1.client, "get_dependency_summary", { workspacePath: fixture.repoDir }),
      );
      expect(warmHit.cached).toBe(true);

      const patchCommit = parseJsonResult<{ readonly status: string; readonly evidenceId: string; readonly mergedCommitSha: string }>(
        await callOn(session1.client, "apply_verified_patch", {
          workspacePath: fixture.repoDir,
          operations: [createOp],
          allowProjectTestExecution: true,
        }),
      );
      expect(patchCommit.status).toBe("committed");
      committedPatchEvidenceId = patchCommit.evidenceId;
      expect(fs.existsSync(fixture.execMarkerPath)).toBe(true);

      const afterCommitSummary = parseJsonResult<{ readonly cached: boolean; readonly summary: { readonly fileCount: number } }>(
        await callOn(session1.client, "get_dependency_summary", { workspacePath: fixture.repoDir }),
      );
      expect(afterCommitSummary.cached).toBe(false);
      expect(afterCommitSummary.summary.fileCount).toBe(4);

      // 4) Authorized noisy-test refactor commit + destructive Public API breaking rollback
      const moveCommit = parseJsonResult<{ readonly status: string }>(
        await callOn(session1.client, "apply_safe_refactor_step", {
          workspacePath: fixture.repoDir,
          operation: "moveSymbol",
          symbolId: computeTax.symbolId,
          targetFile: "src/tax.ts",
          preserveReExport: true,
          allowProjectTestExecution: true,
        }),
      );
      expect(moveCommit.status).toBe("committed");

      const headBeforeBreak = runGit(fixture.repoDir, ["rev-parse", "HEAD"]);
      const breakingRaw = await callOn(session1.client, "apply_safe_refactor_step", {
        workspacePath: fixture.repoDir,
        operation: "renameSymbol",
        symbolId: "sym:v1|src/index.ts|function|publicContractEntry",
        newName: "brokenExportName",
        allowProjectTestExecution: true,
      });
      expect(breakingRaw.isError).toBe(true);
      const breaking = parseJsonResult<{ readonly status: string; readonly reason: { readonly code: string } }>(
        breakingRaw,
      );
      expect(breaking.status).toBe("rolled_back");
      expect(breaking.reason.code).toBe("VERIFICATION_BLOCKED");
      expect(runGit(fixture.repoDir, ["rev-parse", "HEAD"])).toBe(headBeforeBreak);
      expect(session1.protocolErrors).toHaveLength(0);
    } finally {
      await session1.close();
    }

    // 5) Fresh stdio server restart: persisted evidence, sandbox_maintenance, rollback_evidence & cache invalidation
    const session2 = await openStdioMcpSession(fixture);
    try {
      const evidenceById = parseJsonResult<{ readonly mode: string; readonly record: { readonly outcome: string } }>(
        await callOn(session2.client, "get_evidence", { evidenceId: committedPatchEvidenceId }),
      );
      expect(evidenceById.mode).toBe("record");
      expect(evidenceById.record.outcome).toBe("committed");

      const maint = parseJsonResult<{ readonly inventory: { readonly lockStatus: { readonly status: string } } }>(
        await callOn(session2.client, "sandbox_maintenance", { workspacePath: fixture.repoDir, action: "status" }),
      );
      expect(maint.inventory.lockStatus.status).toBe("unlocked");

      // Warm cache on session 2 before rollback
      await callOn(session2.client, "get_dependency_summary", { workspacePath: fixture.repoDir });
      const warm2 = parseJsonResult<{ readonly cached: boolean }>(
        await callOn(session2.client, "get_dependency_summary", { workspacePath: fixture.repoDir }),
      );
      expect(warm2.cached).toBe(true);

      const rollbackApply = parseJsonResult<{ readonly dryRun: boolean; readonly revertCommitSha: string | null }>(
        await callOn(session2.client, "rollback_evidence", {
          workspacePath: fixture.repoDir,
          evidenceId: committedPatchEvidenceId,
          apply: true,
        }),
      );
      expect(rollbackApply.dryRun).toBe(false);
      expect(rollbackApply.revertCommitSha).toBeTruthy();

      const afterRollbackSummary = parseJsonResult<{ readonly cached: boolean }>(
        await callOn(session2.client, "get_dependency_summary", { workspacePath: fixture.repoDir }),
      );
      expect(afterRollbackSummary.cached).toBe(false);
      expect(session2.protocolErrors).toHaveLength(0);

      // Every single tool enumerated from tools/list was exercised over real stdio!
      expect([...exercisedTools].sort()).toEqual(listedNames);
    } finally {
      await session2.close();
    }
  }, 150_000);

  it("enforces concurrent WORKSPACE_BUSY, clean request cancellation, and 100% raw JSON-RPC stdout purity", async () => {
    const fixture = createStdioFixture();
    const session = await openStdioMcpSession(fixture);

    try {
      // 1) Concurrent write exclusion over real stdio
      const headBefore = runGit(fixture.repoDir, ["rev-parse", "HEAD"]);
      const [writeA, writeB] = await Promise.all([
        session.client.callTool({
          name: "apply_safe_refactor_step",
          arguments: {
            workspacePath: fixture.repoDir,
            operation: "renameSymbol",
            symbolId: "sym:v1|src/service.ts|function|computeTax",
            newName: "computeTaxA",
            allowProjectTestExecution: true,
          },
        }),
        session.client.callTool({
          name: "apply_safe_refactor_step",
          arguments: {
            workspacePath: fixture.repoDir,
            operation: "renameSymbol",
            symbolId: "sym:v1|src/service.ts|function|computeTax",
            newName: "computeTaxB",
            allowProjectTestExecution: true,
          },
        }),
      ]);

      const parsed = [writeA, writeB].map((res) => ({
        isError: res.isError === true,
        payload: parseJsonResult<Record<string, unknown>>(res),
      }));
      expect(parsed.filter((item) => !item.isError && item.payload["status"] === "committed")).toHaveLength(1);
      expect(
        parsed.filter(
          (item) =>
            item.isError &&
            (item.payload["error"] as { readonly code?: string } | undefined)?.code === "WORKSPACE_BUSY",
        ),
      ).toHaveLength(1);
      expect(Number(runGit(fixture.repoDir, ["rev-list", "--count", `${headBefore}..HEAD`]))).toBe(1);

      // 2) Client cancellation via AbortController leaves server responsive with zero stuck leases
      const controller = new AbortController();
      const pendingCall = session.client.callTool(
        {
          name: "assess_architecture",
          arguments: { workspacePath: fixture.repoDir },
        },
        undefined,
        { signal: controller.signal },
      );
      controller.abort(new Error("user cancelled request"));
      await expect(pendingCall).rejects.toThrow();

      const healthAfterCancel = parseJsonResult<{ readonly status: string }>(
        await session.client.callTool({
          name: "open_workspace",
          arguments: { workspacePath: fixture.repoDir },
        }),
      );
      expect(healthAfterCancel.status).toBe("healthy");
      expect(session.protocolErrors).toHaveLength(0);
    } finally {
      await session.close();
    }

    // 3) Raw stdout line-by-line JSON-RPC 2.0 frame audit on compiled mcpEntry.js (even during noisy tests)
    const rawStdoutLines = await new Promise<readonly string[]>((resolve, reject) => {
      const child = spawn(process.execPath, [DIST_MCP_ENTRY], {
        cwd: fixture.outer,
        env: buildChildEnv(fixture),
        stdio: ["pipe", "pipe", "pipe"],
      });

      const lines: string[] = [];
      let buffer = "";

      const sendFrame = (msg: Record<string, unknown>): void => {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      };

      child.stdout.on("data", (chunk: Buffer | string) => {
        buffer += String(chunk);
        const parts = buffer.split(/\r?\n/);
        buffer = parts.pop() ?? "";
        for (const line of parts) {
          if (line.trim().length === 0) continue;
          lines.push(line);
          const frame = JSON.parse(line) as { readonly id?: number };
          if (frame.id === 1) {
            sendFrame({ jsonrpc: "2.0", method: "notifications/initialized" });
            sendFrame({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
          } else if (frame.id === 2) {
            sendFrame({
              jsonrpc: "2.0",
              id: 3,
              method: "tools/call",
              params: {
                name: "apply_verified_patch",
                arguments: {
                  workspacePath: fixture.repoDir,
                  operations: [
                    {
                      kind: "create",
                      path: "src/rawAudit.ts",
                      content: "export const rawAudit = true;\n",
                    },
                  ],
                  allowProjectTestExecution: true,
                },
              },
            });
          } else if (frame.id === 3) {
            child.stdin.end();
          }
        }
      });

      child.on("error", reject);
      child.on("close", (code) => {
        if (buffer.trim().length > 0) {
          lines.push(buffer.trim());
        }
        if (code !== 0) {
          reject(new Error(`mcpEntry exited with code ${String(code)}`));
          return;
        }
        resolve(lines);
      });

      sendFrame({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "raw-frame-audit", version: "1.0.0" },
        },
      });
    });

    expect(rawStdoutLines).toHaveLength(3);
    const frameIds: number[] = [];
    for (const line of rawStdoutLines) {
      expect(line.startsWith("{")).toBe(true);
      expect(line).not.toMatch(/^NOISY_TEST_LINE_/);
      const parsed = JSON.parse(line) as { readonly jsonrpc?: string; readonly id?: number };
      expect(parsed.jsonrpc).toBe("2.0");
      expect(typeof parsed.id).toBe("number");
      frameIds.push(parsed.id as number);
    }
    expect(frameIds).toEqual([1, 2, 3]);
  }, 120_000);
});
