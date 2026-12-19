import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const DIST_MCP_ENTRY = path.join(REPO_ROOT, "dist", "composition", "mcpEntry.js");
const DIST_CLI_ENTRY = path.join(REPO_ROOT, "dist", "composition", "cliEntry.js");

const tempDirsToCleanup: string[] = [];

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

interface TempMcpRepo {
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
}

function createTempMcpGitRepo(options?: { readonly noisyTests?: boolean }): TempMcpRepo {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "refact-m8-mcp-e2e-"));
  tempDirsToCleanup.push(outer);
  const repoDir = path.join(outer, "repo");
  const managedTempRoot = path.join(outer, "sandbox-root");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const noisyBlock =
    options?.noisyTests === true
      ? [
          "for (let i = 0; i < 60; i += 1) {",
          '  console.log(`NOISY_TARGET_STDOUT_${i}: {"not":"mcp-frame"} <<<>>>`);',
          "}",
        ].join("\n")
      : "";

  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "mcp-e2e-fixture",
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
      "export async function loadExtra(specifier: string): Promise<unknown> {",
      "  return import(specifier);",
      "}",
      "",
    ].join("\n"),
    "test/app.test.mjs": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { formatReceipt, publicContractEntry } from "../src/index.ts";',
      "",
      'test("service and public contract behave deterministically", () => {',
      noisyBlock,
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

  runGit(repoDir, ["init"]);
  runGit(repoDir, ["config", "user.name", "Refact MCP E2E"]);
  runGit(repoDir, ["config", "user.email", "mcp-e2e@example.com"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial mcp fixture"]);
  const initialSha = runGit(repoDir, ["rev-parse", "HEAD"]);

  return { repoDir, managedTempRoot, initialSha };
}

function extractTextContent(result: unknown): string {
  expect(typeof result === "object" && result !== null && "content" in result).toBe(true);
  const content = (result as { readonly content?: unknown }).content as readonly {
    readonly type: string;
    readonly text?: string;
  }[];
  expect(Array.isArray(content)).toBe(true);
  expect(content.length).toBeGreaterThan(0);
  const first = content[0];
  expect(first?.type).toBe("text");
  return first?.text ?? "";
}

function parseJsonToolResult<T>(result: unknown): T {
  const raw = extractTextContent(result);
  return JSON.parse(raw) as T;
}

function collectStringValues(value: unknown, output: string[]): void {
  if (typeof value === "string") {
    output.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringValues(item, output);
    }
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) {
      collectStringValues(entry, output);
    }
  }
}

function assertNoHostPathOrSourceLeak(rawText: string, repoDir: string): void {
  const canonical = fs.realpathSync.native(repoDir);
  const posixCanonical = canonical.split(path.sep).join("/");
  expect(rawText.toLowerCase()).not.toContain(canonical.toLowerCase());
  expect(rawText.toLowerCase()).not.toContain(posixCanonical.toLowerCase());
  expect(rawText).not.toContain("return Math.round(amount * 0.1);");

  const parsed: unknown = JSON.parse(rawText);
  const strings: string[] = [];
  collectStringValues(parsed, strings);
  for (const text of strings) {
    expect(text).not.toMatch(/(?<![A-Za-z0-9_])[A-Za-z]:\\/);
  }
}

afterEach(() => {
  while (tempDirsToCleanup.length > 0) {
    const dir = tempDirsToCleanup.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("MCP Server protocol E2E", () => {
  beforeAll(() => {
    expect(fs.existsSync(DIST_MCP_ENTRY)).toBe(true);
    expect(fs.existsSync(DIST_CLI_ENTRY)).toBe(true);
  });

  it("runs full read -> safe refactor -> cache invalidation -> rollback -> evidence -> concurrency -> validation -> shutdown over InMemoryTransport", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempMcpGitRepo();
    const stateRoot = path.join(path.dirname(repoDir), "state-root");
    const app = createApplication({ stateRoot, sandboxOptions: { managedTempRoot } });
    const serverHandle = createMcpServerInstance(app, { maxCacheEntries: 32 });
    const client = new Client({ name: "mcp-e2e-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([serverHandle.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // 0) Verify all 16 tools are registered with flat object schemas & honest descriptions
      const toolsList = await client.listTools();
      const toolNames = toolsList.tools.map((tool) => tool.name).sort();
      expect(toolNames).toEqual([
        "apply_safe_refactor_step",
        "apply_verified_patch",
        "assess_architecture",
        "describe_patch_contract",
        "discover_workspace",
        "find_references",
        "generate_refactor_plan",
        "get_dependency_summary",
        "get_evidence",
        "get_patch_fingerprint",
        "get_refactor_slice",
        "list_symbols",
        "list_unknowns",
        "open_workspace",
        "rollback_evidence",
        "sandbox_maintenance",
      ]);
      for (const tool of toolsList.tools) {
        expect(tool.inputSchema.type).toBe("object");
        expect(tool.description?.length).toBeGreaterThan(20);
      }

      // 1) Read-only chain: open_workspace -> get_dependency_summary -> list_symbols -> find_references -> list_unknowns -> generate_refactor_plan
      const openedRaw = await client.callTool({
        name: "open_workspace",
        arguments: { workspacePath: repoDir },
      });
      expect(openedRaw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(openedRaw), repoDir);
      const opened = parseJsonToolResult<{
        readonly workspace: { readonly workspaceId: string; readonly revision: { readonly kind: string; readonly value: string } };
        readonly status: string;
      }>(openedRaw);
      expect(opened.status).toBe("healthy");
      expect(opened.workspace.revision.value).toBe(initialSha);

      const summary1Raw = await client.callTool({
        name: "get_dependency_summary",
        arguments: { workspacePath: repoDir },
      });
      expect(summary1Raw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(summary1Raw), repoDir);
      const summary1 = parseJsonToolResult<{
        readonly cached: boolean;
        readonly workspace: { readonly revision: { readonly value: string } };
        readonly summary: { readonly fileCount: number };
      }>(summary1Raw);
      expect(summary1.cached).toBe(false);
      expect(summary1.summary.fileCount).toBe(3);

      // list_unknowns reuses the cached analyzeWorkspace snapshot
      const unknownsRaw = await client.callTool({
        name: "list_unknowns",
        arguments: { workspacePath: repoDir, severity: "blocking" },
      });
      expect(unknownsRaw.isError).not.toBe(true);
      const unknowns = parseJsonToolResult<{
        readonly cached: boolean;
        readonly total: number;
        readonly items: readonly { readonly category: string; readonly file: string }[];
      }>(unknownsRaw);
      expect(unknowns.cached).toBe(true);
      expect(unknowns.total).toBe(1);
      expect(unknowns.items[0]?.category).toBe("dynamic_import");

      // list_symbols with distinct pagination/filter parameters do not collide in cache
      const allSymbolsRaw = await client.callTool({
        name: "list_symbols",
        arguments: { workspacePath: repoDir, file: "src/service.ts" },
      });
      expect(allSymbolsRaw.isError).not.toBe(true);
      const allSymbols = parseJsonToolResult<{
        readonly cached: boolean;
        readonly symbols: { readonly total: number; readonly items: readonly { readonly name: string; readonly symbolId: string }[] };
      }>(allSymbolsRaw);
      expect(allSymbols.cached).toBe(false);
      expect(allSymbols.symbols.total).toBe(2);

      const pagedSymbolsRaw = await client.callTool({
        name: "list_symbols",
        arguments: { workspacePath: repoDir, file: "src/service.ts", limit: 1, offset: 0 },
      });
      const pagedSymbols = parseJsonToolResult<{
        readonly cached: boolean;
        readonly symbols: { readonly items: readonly { readonly name: string }[]; readonly hasMore: boolean };
      }>(pagedSymbolsRaw);
      expect(pagedSymbols.cached).toBe(false);
      expect(pagedSymbols.symbols.items).toHaveLength(1);
      expect(pagedSymbols.symbols.hasMore).toBe(true);

      const computeTaxSymbol = allSymbols.symbols.items.find((item) => item.name === "computeTax");
      expect(computeTaxSymbol).toBeDefined();

      const refsRaw = await client.callTool({
        name: "find_references",
        arguments: {
          workspacePath: repoDir,
          symbolId: computeTaxSymbol!.symbolId,
          includeDeclaration: true,
        },
      });
      expect(refsRaw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(refsRaw), repoDir);
      const refs = parseJsonToolResult<{
        readonly references: { readonly total: number };
      }>(refsRaw);
      expect(refs.references.total).toBeGreaterThanOrEqual(2);

      const planRaw = await client.callTool({
        name: "generate_refactor_plan",
        arguments: { workspacePath: repoDir },
      });
      expect(planRaw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(planRaw), repoDir);
      const plan = parseJsonToolResult<{
        readonly cached: boolean;
        readonly plan: {
          readonly blockedFiles: readonly { readonly file: string }[];
          readonly workOrders: readonly { readonly orderId: string; readonly priority: number }[];
        };
      }>(planRaw);
      expect(plan.cached).toBe(false);
      expect(plan.plan.blockedFiles.some((item) => item.file === "src/dynamicPlugin.ts")).toBe(true);
      expect(plan.plan.workOrders.length).toBeGreaterThan(0);

      // 1b) get_refactor_slice: cache miss -> cache hit -> scope isolation -> zero leaks
      const slice1Raw = await client.callTool({
        name: "get_refactor_slice",
        arguments: { workspacePath: repoDir, file: "src/service.ts" },
      });
      expect(slice1Raw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(slice1Raw), repoDir);
      const slice1 = parseJsonToolResult<{
        readonly cached: boolean;
        readonly slice: {
          readonly file: string;
          readonly symbols: readonly { readonly name: string }[];
          readonly externalConsumers: { readonly totalConsumers: number };
        };
      }>(slice1Raw);
      expect(slice1.cached).toBe(false);
      expect(slice1.slice.file).toBe("src/service.ts");
      expect(slice1.slice.symbols.map((s) => s.name)).toContain("computeTax");

      const slice2Raw = await client.callTool({
        name: "get_refactor_slice",
        arguments: { workspacePath: repoDir, file: "src/service.ts", maxConsumers: 50 },
      });
      expect(slice2Raw.isError).not.toBe(true);
      expect(parseJsonToolResult<{ readonly cached: boolean }>(slice2Raw).cached).toBe(true);

      const sliceIsolatedRaw = await client.callTool({
        name: "get_refactor_slice",
        arguments: { workspacePath: repoDir, file: "src/service.ts", maxConsumers: 1 },
      });
      expect(sliceIsolatedRaw.isError).not.toBe(true);
      expect(parseJsonToolResult<{ readonly cached: boolean }>(sliceIsolatedRaw).cached).toBe(false);

      // 1c) assess_architecture: cache miss -> cache hit -> zero host path leaks
      const assess1Raw = await client.callTool({
        name: "assess_architecture",
        arguments: { workspacePath: repoDir },
      });
      expect(assess1Raw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(assess1Raw), repoDir);
      const assess1 = parseJsonToolResult<{
        readonly cached: boolean;
        readonly evolution: { readonly available: boolean };
        readonly moduleDependencies: { readonly summary: { readonly moduleCount: number } };
      }>(assess1Raw);
      expect(assess1.cached).toBe(false);
      expect(assess1.evolution.available).toBe(true);
      expect(assess1.moduleDependencies.summary.moduleCount).toBeGreaterThanOrEqual(1);

      const assess2Raw = await client.callTool({
        name: "assess_architecture",
        arguments: { workspacePath: repoDir },
      });
      expect(assess2Raw.isError).not.toBe(true);
      expect(parseJsonToolResult<{ readonly cached: boolean }>(assess2Raw).cached).toBe(true);

      // 2) Safe refactor step (moveSymbol computeTax -> src/tax.ts) with explicit project test authorization
      const moveRaw = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "moveSymbol",
          symbolId: computeTaxSymbol!.symbolId,
          targetFile: "src/tax.ts",
          preserveReExport: true,
          allowProjectTestExecution: true,
        },
      });
      expect(moveRaw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(moveRaw), repoDir);
      const moveOutcome = parseJsonToolResult<{
        readonly status: string;
        readonly evidenceId: string;
        readonly mergedCommitSha: string;
      }>(moveRaw);
      expect(moveOutcome.status).toBe("committed");
      expect(moveOutcome.mergedCommitSha).not.toBe(initialSha);
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(moveOutcome.mergedCommitSha);

      // 3) After commit, get_dependency_summary cache is invalidated and reflects latest state
      const summaryAfterRaw = await client.callTool({
        name: "get_dependency_summary",
        arguments: { workspacePath: repoDir },
      });
      expect(summaryAfterRaw.isError).not.toBe(true);
      const summaryAfter = parseJsonToolResult<{
        readonly cached: boolean;
        readonly workspace: { readonly revision: { readonly value: string } };
        readonly summary: { readonly fileCount: number };
      }>(summaryAfterRaw);
      expect(summaryAfter.cached).toBe(false);
      expect(summaryAfter.workspace.revision.value).toBe(moveOutcome.mergedCommitSha);
      expect(summaryAfter.summary.fileCount).toBe(4);

      const sliceAfterCommitRaw = await client.callTool({
        name: "get_refactor_slice",
        arguments: { workspacePath: repoDir, file: "src/service.ts" },
      });
      expect(sliceAfterCommitRaw.isError).not.toBe(true);
      expect(parseJsonToolResult<{ readonly cached: boolean }>(sliceAfterCommitRaw).cached).toBe(false);

      const assessAfterCommitRaw = await client.callTool({
        name: "assess_architecture",
        arguments: { workspacePath: repoDir },
      });
      expect(assessAfterCommitRaw.isError).not.toBe(true);
      expect(parseJsonToolResult<{ readonly cached: boolean }>(assessAfterCommitRaw).cached).toBe(false);

      // 4) Public-API-breaking refactor (rename exported publicContractEntry) is blocked & rolled back
      const headBeforeRollback = runGit(repoDir, ["rev-parse", "HEAD"]);
      const indexBeforeRollback = fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8");

      const breakingRaw = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "renameSymbol",
          symbolId: "sym:v1|src/index.ts|function|publicContractEntry",
          newName: "renamedPublicContract",
          allowProjectTestExecution: true,
        },
      });
      expect(breakingRaw.isError).toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(breakingRaw), repoDir);
      const breakingOutcome = parseJsonToolResult<{
        readonly status: string;
        readonly evidenceId: string;
        readonly reason: { readonly code: string };
      }>(breakingRaw);
      expect(breakingOutcome.status).toBe("rolled_back");
      expect(breakingOutcome.reason.code).toBe("VERIFICATION_BLOCKED");
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headBeforeRollback);
      expect(fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8")).toBe(indexBeforeRollback);

      // 5) Read back audit evidence by ID and paginated summary list
      const evidenceRecordRaw = await client.callTool({
        name: "get_evidence",
        arguments: { evidenceId: breakingOutcome.evidenceId },
      });
      expect(evidenceRecordRaw.isError).not.toBe(true);
      assertNoHostPathOrSourceLeak(extractTextContent(evidenceRecordRaw), repoDir);
      const evidenceRecord = parseJsonToolResult<{
        readonly mode: string;
        readonly record: { readonly evidenceId: string; readonly outcome: string };
      }>(evidenceRecordRaw);
      expect(evidenceRecord.mode).toBe("record");
      expect(evidenceRecord.record.evidenceId).toBe(breakingOutcome.evidenceId);
      expect(evidenceRecord.record.outcome).toBe("rolled_back");

      const evidenceListRaw = await client.callTool({
        name: "get_evidence",
        arguments: { offset: 0, limit: 10 },
      });
      expect(evidenceListRaw.isError).not.toBe(true);
      const evidenceList = parseJsonToolResult<{
        readonly mode: string;
        readonly page: { readonly total: number };
      }>(evidenceListRaw);
      expect(evidenceList.mode).toBe("list");
      expect(evidenceList.page.total).toBeGreaterThanOrEqual(2);

      // 7) Concurrent apply_safe_refactor_step on the same workspace: no stomping, one commits and one gets WORKSPACE_BUSY
      const headBeforeConcurrent = runGit(repoDir, ["rev-parse", "HEAD"]);
      const [conc1, conc2] = await Promise.all([
        client.callTool({
          name: "apply_safe_refactor_step",
          arguments: {
            workspacePath: repoDir,
            operation: "renameSymbol",
            symbolId: "sym:v1|src/tax.ts|function|computeTax",
            newName: "calculateTaxAmount",
            allowProjectTestExecution: true,
          },
        }),
        client.callTool({
          name: "apply_safe_refactor_step",
          arguments: {
            workspacePath: repoDir,
            operation: "renameSymbol",
            symbolId: "sym:v1|src/tax.ts|function|computeTax",
            newName: "calculateTaxRate",
            allowProjectTestExecution: true,
          },
        }),
      ]);

      const parsedConcurrent = [conc1, conc2].map((res) => ({
        isError: res.isError === true,
        payload: parseJsonToolResult<Record<string, unknown>>(res),
      }));
      const committedResults = parsedConcurrent.filter(
        (item) => !item.isError && item.payload.status === "committed",
      );
      const busyResults = parsedConcurrent.filter((item) => {
        const errorObj = item.payload.error as { readonly code?: string } | undefined;
        return item.isError && errorObj?.code === "WORKSPACE_BUSY";
      });
      expect(committedResults).toHaveLength(1);
      expect(busyResults).toHaveLength(1);

      const commitDiffCount = Number(
        runGit(repoDir, ["rev-list", "--count", `${headBeforeConcurrent}..HEAD`]),
      );
      expect(commitDiffCount).toBe(1);
      const worktreeLines = runGit(repoDir, ["worktree", "list", "--porcelain"])
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "));
      expect(worktreeLines).toHaveLength(1);

      // 8) Invalid arguments rejected by Zod (cross-field missing targetFile, unknown field, invalid path)
      const missingTargetRaw = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "moveSymbol",
          symbolId: "sym:v1|src/service.ts|function|formatReceipt",
        },
      });
      expect(missingTargetRaw.isError).toBe(true);
      const missingTarget = parseJsonToolResult<{ readonly error: { readonly code: string } }>(
        missingTargetRaw,
      );
      expect(missingTarget.error.code).toBe("INVALID_ARGUMENTS");

      const unknownKeyRaw = await client.callTool({
        name: "open_workspace",
        arguments: {
          workspacePath: repoDir,
          unexpectedExtraField: true,
        },
      });
      expect(unknownKeyRaw.isError).toBe(true);

      const traversalPathRaw = await client.callTool({
        name: "list_symbols",
        arguments: {
          workspacePath: repoDir,
          file: "../outside.ts",
        },
      });
      expect(traversalPathRaw.isError).toBe(true);
      const traversalPath = parseJsonToolResult<{ readonly error: { readonly code: string } }>(
        traversalPathRaw,
      );
      expect(traversalPath.error.code).toBe("INVALID_ARGUMENTS");

      // Populate cache after the concurrent commit, verify sandbox_maintenance + rollback_evidence cache invalidation, then shutdown
      const postConcurrentSummaryRaw = await client.callTool({
        name: "get_dependency_summary",
        arguments: { workspacePath: repoDir },
      });
      expect(postConcurrentSummaryRaw.isError).not.toBe(true);
      expect(serverHandle.readCache.getStats().size).toBeGreaterThan(0);

      const statusRaw = await client.callTool({
        name: "sandbox_maintenance",
        arguments: { workspacePath: repoDir, action: "status" },
      });
      expect(statusRaw.isError).not.toBe(true);
      const statusPayload = parseJsonToolResult<{
        readonly inventory: { readonly lockStatus: { readonly status: string } };
      }>(statusRaw);
      expect(statusPayload.inventory.lockStatus.status).toBe("unlocked");

      const committedId = (committedResults[0]?.payload as { readonly evidenceId?: string } | undefined)
        ?.evidenceId;
      expect(typeof committedId).toBe("string");
      const rollbackApplyRaw = await client.callTool({
        name: "rollback_evidence",
        arguments: { workspacePath: repoDir, evidenceId: committedId as string, apply: true },
      });
      expect(rollbackApplyRaw.isError).not.toBe(true);
      const rollbackPayload = parseJsonToolResult<{
        readonly dryRun: boolean;
        readonly revertCommitSha: string | null;
      }>(rollbackApplyRaw);
      expect(rollbackPayload.dryRun).toBe(false);
      expect(rollbackPayload.revertCommitSha).toBeTruthy();

      // Cache MUST be invalidated after rollback_evidence apply=true
      const postRollbackSummaryRaw = await client.callTool({
        name: "get_dependency_summary",
        arguments: { workspacePath: repoDir },
      });
      expect(postRollbackSummaryRaw.isError).not.toBe(true);
      expect(parseJsonToolResult<{ readonly cached: boolean }>(postRollbackSummaryRaw).cached).toBe(
        false,
      );

      await serverHandle.shutdown();
      expect(serverHandle.readCache.getStats().size).toBe(0);
      expect(serverHandle.guard.getActiveCounts().shuttingDown).toBe(true);
    } finally {
      await client.close();
      await serverHandle.shutdown();
    }
  }, 120_000);

  it("keeps MCP stdio stdout 100% pure even when target project tests print noisy console.log via compiled mcpEntry and cliEntry serve", async () => {
    const { repoDir } = createTempMcpGitRepo({ noisyTests: true });
    const stdioStateRoot = path.join(path.dirname(repoDir), "stdio-state");
    const childEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) {
        childEnv[k] = v;
      }
    }
    childEnv["FASC_STATE_DIR"] = stdioStateRoot;
    let capturedStderr = "";

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST_MCP_ENTRY],
      cwd: REPO_ROOT,
      env: childEnv,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      capturedStderr += String(chunk);
    });

    const protocolErrors: Error[] = [];
    transport.onerror = (err: Error) => {
      protocolErrors.push(err);
    };

    const client = new Client({ name: "stdio-e2e-client", version: "1.0.0" });
    await client.connect(transport);

    try {
      const openedRaw = await client.callTool({
        name: "open_workspace",
        arguments: { workspacePath: repoDir },
      });
      expect(openedRaw.isError).not.toBe(true);

      // Run a real refactor whose target project test prints 60 lines of noisy stdout!
      const refactorRaw = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "renameSymbol",
          symbolId: "sym:v1|src/service.ts|function|computeTax",
          newName: "computeSalesTax",
          allowProjectTestExecution: true,
        },
      });
      expect(refactorRaw.isError).not.toBe(true);
      const outcome = parseJsonToolResult<{ readonly status: string; readonly evidenceId: string }>(
        refactorRaw,
      );
      expect(outcome.status).toBe("committed");

      // Follow-up MCP call over the exact same stdio stream proves zero protocol frame corruption
      const evidenceRaw = await client.callTool({
        name: "get_evidence",
        arguments: { evidenceId: outcome.evidenceId },
      });
      expect(evidenceRaw.isError).not.toBe(true);
      const evidence = parseJsonToolResult<{ readonly record: { readonly outcome: string } }>(
        evidenceRaw,
      );
      expect(evidence.record.outcome).toBe("committed");
      expect(protocolErrors).toHaveLength(0);
      expect(capturedStderr).toContain("MCP stdio server ready");
    } finally {
      await client.close();
    }

    // Also smoke-test unified `fasc serve` entrypoint via compiled cliEntry.js
    const cliServeTransport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST_CLI_ENTRY, "serve"],
      cwd: REPO_ROOT,
      env: childEnv,
      stderr: "pipe",
    });
    const cliServeClient = new Client({ name: "cli-serve-client", version: "1.0.0" });
    await cliServeClient.connect(cliServeTransport);
    try {
      const tools = await cliServeClient.listTools();
      expect(tools.tools).toHaveLength(16);
    } finally {
      await cliServeClient.close();
    }
  }, 60_000);
});
