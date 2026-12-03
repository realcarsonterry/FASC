import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";

const tempDirs: string[] = [];

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function buildGodClassSource(): string {
  return [
    'import { computeLegacyTaxRate } from "./legacyTax.ts";',
    "",
    "export interface OrderLine {",
    "  readonly sku: string;",
    "  readonly unitPriceCents: number;",
    "  readonly quantity: number;",
    "}",
    "",
    "export interface OrderSummary {",
    "  readonly subtotalCents: number;",
    "  readonly discountCents: number;",
    "  readonly taxCents: number;",
    "  readonly totalCents: number;",
    "  readonly lineCount: number;",
    "}",
    "",
    "export class OrderLedger {",
    "  #lines: OrderLine[] = [];",
    "  #discountBps: number;",
    "  #regionCode: string;",
    "  #auditTrail: string[] = [];",
    "",
    "  constructor(regionCode: string, discountBps = 0) {",
    "    this.#regionCode = regionCode;",
    "    this.#discountBps = discountBps;",
    "    this.#auditTrail.push(`init:${regionCode}:${String(discountBps)}`);",
    "  }",
    "",
    "  public addLine(line: OrderLine): void {",
    "    if (line.quantity <= 0) {",
    '      throw new Error("Quantity must be positive");',
    "    }",
    "    if (line.unitPriceCents < 0) {",
    '      throw new Error("Unit price cannot be negative");',
    "    }",
    "    this.#lines.push({ ...line });",
    "    this.#auditTrail.push(`add:${line.sku}:${String(line.quantity)}`);",
    "  }",
    "",
    "  public setDiscountBps(nextBps: number): void {",
    "    if (nextBps < 0 || nextBps > 5000) {",
    '      throw new Error("Discount out of range");',
    "    }",
    "    this.#discountBps = nextBps;",
    "    this.#auditTrail.push(`discount:${String(nextBps)}`);",
    "  }",
    "",
    "  public getAuditTrail(): readonly string[] {",
    "    return [...this.#auditTrail];",
    "  }",
    "",
    "  public getLineCount(): number {",
    "    return this.#lines.length;",
    "  }",
    "",
    "  public summarize(): OrderSummary {",
    "    let subtotalCents = 0;",
    "    for (const line of this.#lines) {",
    "      if (line.quantity > 0) {",
    "        subtotalCents += line.unitPriceCents * line.quantity;",
    "      }",
    "    }",
    "    const discountCents = Math.round((subtotalCents * this.#discountBps) / 10_000);",
    "    const taxable = Math.max(0, subtotalCents - discountCents);",
    "    const rate = computeLegacyTaxRate(this.#regionCode);",
    "    const taxCents = Math.round(taxable * rate);",
    "    const totalCents = taxable + taxCents;",
    "    return {",
    "      subtotalCents,",
    "      discountCents,",
    "      taxCents,",
    "      totalCents,",
    "      lineCount: this.#lines.length,",
    "    };",
    "  }",
    "",
    "  public formatReceipt(): string {",
    "    const summary = this.summarize();",
    "    return [",
    "      `region=${this.#regionCode}`,",
    "      `lines=${String(summary.lineCount)}`,",
    "      `subtotal=${String(summary.subtotalCents)}`,",
    "      `discount=${String(summary.discountCents)}`,",
    "      `tax=${String(summary.taxCents)}`,",
    "      `total=${String(summary.totalCents)}`,",
    '    ].join("|");',
    "  }",
    "}",
    "",
  ].join("\n");
}

function createTempPatchGitRepo(options?: { readonly includeTestScript?: boolean }) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "refact-m12-patch-e2e-"));
  tempDirs.push(outer);
  const repoDir = path.join(outer, "repo");
  const managedTempRoot = path.join(outer, "sandbox");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const scripts =
    options?.includeTestScript === false
      ? {}
      : { test: "node --test tests/*.test.ts" };

  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "patch-e2e-fixture",
        version: "1.0.0",
        type: "module",
        scripts,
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
    "src/legacyTax.ts": [
      "export function computeLegacyTaxRate(regionCode: string): number {",
      '  return regionCode === "EU" ? 0.2 : 0.1;',
      "}",
      "",
    ].join("\n"),
    "src/orderLedger.ts": buildGodClassSource(),
    "src/index.ts": [
      'export { OrderLedger } from "./orderLedger.ts";',
      'export type { OrderLine, OrderSummary } from "./orderLedger.ts";',
      "",
    ].join("\n"),
    "tests/smoke.test.ts": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { OrderLedger } from "../src/index.ts";',
      "",
      'test("baseline smoke test", () => {',
      '  const ledger = new OrderLedger("US");',
      '  ledger.addLine({ sku: "A1", unitPriceCents: 1000, quantity: 2 });',
      "  assert.equal(ledger.summarize().totalCents, 2200);",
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
  runGit(repoDir, ["config", "user.name", "Refact M12 E2E"]);
  runGit(repoDir, ["config", "user.email", "m12@example.com"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial m12 fixture"]);
  const initialSha = runGit(repoDir, ["rev-parse", "HEAD"]);

  return { outer, repoDir, managedTempRoot, initialSha };
}

function assertEvidenceSanitized(
  rawJson: string,
  repoDir: string,
  forbiddenSnippets: readonly string[],
): void {
  const canonical = fs.realpathSync.native(repoDir);
  const posixCanonical = canonical.split(path.sep).join("/");
  expect(rawJson.toLowerCase()).not.toContain(canonical.toLowerCase());
  expect(rawJson.toLowerCase()).not.toContain(posixCanonical.toLowerCase());
  for (const snippet of forbiddenSnippets) {
    expect(rawJson).not.toContain(snippet);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("M12 verifiedPatch E2E (lock_behavior + refactor + MCP + CLI)", () => {
  it("enforces lock_behavior boundaries: blocks src edits, requires scripts.test, and commits characterization tests", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempPatchGitRepo();
    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const srcContent = fs.readFileSync(path.join(repoDir, "src/legacyTax.ts"), "utf8");

    // 1) Attempting to edit src/*.ts in lock_behavior MUST fail-closed with zero writes
    const blockedNonTest = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "lock_behavior",
        intent: "add_characterization_tests",
        operations: [
          {
            kind: "replace_full",
            path: "src/legacyTax.ts",
            expectedBeforeFingerprint: computeContentFingerprint(srcContent),
            content: "export function computeLegacyTaxRate(): number { return 0; }\n",
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });
    expect(blockedNonTest.status).toBe("blocked");
    if (blockedNonTest.status === "blocked") {
      expect(blockedNonTest.reason.code).toBe("LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN");
    }
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
    expect(fs.readFileSync(path.join(repoDir, "src/legacyTax.ts"), "utf8")).toBe(srcContent);

    // 2) Adding characterization test commits +1 commit and discloses tsconfig.include caveat
    const charTestContent = [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { OrderLedger } from "../src/index.ts";',
      "",
      'test("OrderLedger characterization locks EU discount and receipt format", () => {',
      '  const ledger = new OrderLedger("EU", 1000);',
      '  ledger.addLine({ sku: "BOOK", unitPriceCents: 2500, quantity: 2 });',
      '  assert.equal(ledger.formatReceipt(), "region=EU|lines=1|subtotal=5000|discount=500|tax=900|total=5400");',
      "  assert.equal(ledger.getAuditTrail().length, 2);",
      "});",
      "",
    ].join("\n");

    const locked = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "lock_behavior",
        intent: "add_characterization_tests",
        operations: [
          {
            kind: "create",
            path: "tests/characterization.test.ts",
            content: charTestContent,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });

    expect(locked.status).toBe("committed");
    if (locked.status === "committed") {
      expect(locked.mergedCommitSha).not.toBe(initialSha);
      expect(locked.limitations.some((line) => line.includes("tsconfig include"))).toBe(true);
    }
    expect(fs.existsSync(path.join(repoDir, "tests/characterization.test.ts"))).toBe(true);
    expect(runGit(repoDir, ["rev-list", "--count", "HEAD"])).toBe("2");

    // 3) Repo without package.json#scripts.test MUST fail with LOCK_BEHAVIOR_REQUIRES_TEST_SCRIPT
    const noTestRepo = createTempPatchGitRepo({ includeTestScript: false });
    const noTestApp = createApplication({ sandboxOptions: { managedTempRoot: noTestRepo.managedTempRoot } });
    const noTestOutcome = await noTestApp.executeSafeRefactorStep({
      targetPath: noTestRepo.repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "lock_behavior",
        intent: "add_characterization_tests",
        operations: [
          {
            kind: "create",
            path: "tests/characterization.test.ts",
            content: charTestContent,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });
    expect(noTestOutcome.status).toBe("rolled_back");
    if (noTestOutcome.status === "rolled_back") {
      expect(noTestOutcome.reason.code).toBe("LOCK_BEHAVIOR_REQUIRES_TEST_SCRIPT");
    }
    expect(runGit(noTestRepo.repoDir, ["rev-parse", "HEAD"])).toBe(noTestRepo.initialSha);
  }, 60_000);

  it("decomposes a ~100-line stateful class with safe file deletion, and rolls back PublicApiGate / TS2322 failures with sanitized evidence", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempPatchGitRepo();
    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const originalLedger = fs.readFileSync(path.join(repoDir, "src/orderLedger.ts"), "utf8");
    const originalLegacyTax = fs.readFileSync(path.join(repoDir, "src/legacyTax.ts"), "utf8");

    // 1) Positive refactor: extract calculation module (acyclic, re-exporting types) + update class + delete legacyTax.ts
    const extractedCalc = [
      "export interface OrderLine {",
      "  readonly sku: string;",
      "  readonly unitPriceCents: number;",
      "  readonly quantity: number;",
      "}",
      "",
      "export interface OrderSummary {",
      "  readonly subtotalCents: number;",
      "  readonly discountCents: number;",
      "  readonly taxCents: number;",
      "  readonly totalCents: number;",
      "  readonly lineCount: number;",
      "}",
      "",
      "export function computeRegionTaxRate(regionCode: string): number {",
      '  return regionCode === "EU" ? 0.2 : 0.1;',
      "}",
      "",
      "export function summarizeOrderLines(",
      "  lines: readonly OrderLine[],",
      "  regionCode: string,",
      "  discountBps: number,",
      "): OrderSummary {",
      "  let subtotalCents = 0;",
      "  for (const line of lines) {",
      "    subtotalCents += line.unitPriceCents * line.quantity;",
      "  }",
      "  const discountCents = Math.round((subtotalCents * discountBps) / 10_000);",
      "  const taxable = Math.max(0, subtotalCents - discountCents);",
      "  const taxCents = Math.round(taxable * computeRegionTaxRate(regionCode));",
      "  return { subtotalCents, discountCents, taxCents, totalCents: taxable + taxCents, lineCount: lines.length };",
      "}",
      "",
    ].join("\n");

    const refactorCommitted = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "decouple_class",
        policy: { allowDeleteFiles: true },
        operations: [
          { kind: "create", path: "src/ledgerCalculator.ts", content: extractedCalc },
          {
            kind: "edit_hunks",
            path: "src/orderLedger.ts",
            expectedBeforeFingerprint: computeContentFingerprint(originalLedger),
            hunks: [
              {
                oldText: [
                  'import { computeLegacyTaxRate } from "./legacyTax.ts";',
                  "",
                  "export interface OrderLine {",
                  "  readonly sku: string;",
                  "  readonly unitPriceCents: number;",
                  "  readonly quantity: number;",
                  "}",
                  "",
                  "export interface OrderSummary {",
                  "  readonly subtotalCents: number;",
                  "  readonly discountCents: number;",
                  "  readonly taxCents: number;",
                  "  readonly totalCents: number;",
                  "  readonly lineCount: number;",
                  "}",
                ].join("\n"),
                newText: [
                  'import { summarizeOrderLines } from "./ledgerCalculator.ts";',
                  'import type { OrderLine, OrderSummary } from "./ledgerCalculator.ts";',
                  'export type { OrderLine, OrderSummary } from "./ledgerCalculator.ts";',
                ].join("\n"),
              },
              {
                oldText: [
                  "  public summarize(): OrderSummary {",
                  "    let subtotalCents = 0;",
                  "    for (const line of this.#lines) {",
                  "      if (line.quantity > 0) {",
                  "        subtotalCents += line.unitPriceCents * line.quantity;",
                  "      }",
                  "    }",
                  "    const discountCents = Math.round((subtotalCents * this.#discountBps) / 10_000);",
                  "    const taxable = Math.max(0, subtotalCents - discountCents);",
                  "    const rate = computeLegacyTaxRate(this.#regionCode);",
                  "    const taxCents = Math.round(taxable * rate);",
                  "    const totalCents = taxable + taxCents;",
                  "    return {",
                  "      subtotalCents,",
                  "      discountCents,",
                  "      taxCents,",
                  "      totalCents,",
                  "      lineCount: this.#lines.length,",
                  "    };",
                  "  }",
                ].join("\n"),
                newText: [
                  "  public summarize(): OrderSummary {",
                  "    return summarizeOrderLines(this.#lines, this.#regionCode, this.#discountBps);",
                  "  }",
                ].join("\n"),
              },
            ],
          },
          {
            kind: "delete",
            path: "src/legacyTax.ts",
            expectedBeforeFingerprint: computeContentFingerprint(originalLegacyTax),
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });

    expect(
      refactorCommitted.status,
      "reason" in refactorCommitted ? JSON.stringify(refactorCommitted.reason) : "",
    ).toBe("committed");
    expect(fs.existsSync(path.join(repoDir, "src/ledgerCalculator.ts"))).toBe(true);
    expect(fs.existsSync(path.join(repoDir, "src/legacyTax.ts"))).toBe(false);
    const shaAfterCommit = runGit(repoDir, ["rev-parse", "HEAD"]);
    expect(shaAfterCommit).not.toBe(initialSha);

    // 2) Deliberate PublicApiGate breakage MUST roll back with zero main-branch changes & sanitized evidence
    const currentIndex = fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8");
    const secretMarker = "UNIQUE_BROKEN_SOURCE_SECRET_TOKEN_999";
    const apiBroken = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: "src/index.ts",
            expectedBeforeFingerprint: computeContentFingerprint(currentIndex),
            content: `// ${secretMarker}\nexport const renamedApi = true;\n`,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });
    expect(apiBroken.status).toBe("rolled_back");
    if (apiBroken.status === "rolled_back") {
      expect(apiBroken.reason.code).toBe("VERIFICATION_BLOCKED");
    }
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(shaAfterCommit);
    expect(fs.readFileSync(path.join(repoDir, "src/index.ts"), "utf8")).toBe(currentIndex);
    const apiEvidence = await app.getEvidence({ evidenceId: apiBroken.evidenceId });
    expect(apiEvidence.ok).toBe(true);
    if (apiEvidence.ok) {
      assertEvidenceSanitized(JSON.stringify(apiEvidence.value), repoDir, [secretMarker]);
    }

    // 3) Deliberate TS2322 type error MUST roll back with zero main-branch changes & sanitized evidence
    const currentCalc = fs.readFileSync(path.join(repoDir, "src/ledgerCalculator.ts"), "utf8");
    const tsSecretMarker = "TS2322_SECRET_SOURCE_LINE_888";
    const typeBroken = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "edit_hunks",
            path: "src/ledgerCalculator.ts",
            expectedBeforeFingerprint: computeContentFingerprint(currentCalc),
            hunks: [
              {
                oldText: 'return regionCode === "EU" ? 0.2 : 0.1;',
                newText: `const wrongType: number = "${tsSecretMarker}";\n  return regionCode === "EU" ? wrongType : 0.1;`,
              },
            ],
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });
    expect(typeBroken.status).toBe("rolled_back");
    if (typeBroken.status === "rolled_back") {
      expect(typeBroken.reason.code).toBe("VERIFICATION_BLOCKED");
    }
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(shaAfterCommit);
    expect(fs.readFileSync(path.join(repoDir, "src/ledgerCalculator.ts"), "utf8")).toBe(currentCalc);
    const tsEvidence = await app.getEvidence({ evidenceId: typeBroken.evidenceId });
    expect(tsEvidence.ok).toBe(true);
    if (tsEvidence.ok) {
      assertEvidenceSanitized(JSON.stringify(tsEvidence.value), repoDir, [tsSecretMarker]);
    }
  }, 60_000);

  it("supports MCP apply_verified_patch (dryRun + commit + cache invalidation) and CLI refactor patch", async () => {
    const { outer, repoDir, managedTempRoot } = createTempPatchGitRepo();
    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const serverHandle = createMcpServerInstance(app, { maxCacheEntries: 16 });
    const client = new Client({ name: "m12-mcp-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([serverHandle.connect(serverTransport), client.connect(clientTransport)]);
    try {
      // Prime MCP read cache
      const beforeSummary = await client.callTool({
        name: "get_dependency_summary",
        arguments: { workspacePath: repoDir },
      });
      expect(beforeSummary.isError).not.toBe(true);

      // Dry-run via MCP apply_verified_patch
      const dryRunRes = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "extract_function",
          dryRun: true,
          operations: [
            { kind: "create", path: "src/helper.ts", content: "export const helperReady = true;\n" },
          ],
        },
      });
      expect(dryRunRes.isError).not.toBe(true);
      expect(fs.existsSync(path.join(repoDir, "src/helper.ts"))).toBe(false);

      // Real commit via MCP apply_verified_patch
      const commitRes = await client.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "extract_function",
          allowProjectTestExecution: true,
          operations: [
            { kind: "create", path: "src/helper.ts", content: "export const helperReady = true;\n" },
          ],
        },
      });
      expect(commitRes.isError).not.toBe(true);
      const commitPayload = JSON.parse(
        ((commitRes.content as readonly { readonly text?: string }[])[0]?.text ?? "{}"),
      ) as { readonly status: string; readonly evidenceId: string };
      expect(commitPayload.status).toBe("committed");

      // Cache must have been invalidated after commit
      const afterSummary = await client.callTool({
        name: "get_dependency_summary",
        arguments: { workspacePath: repoDir },
      });
      const summaryPayload = JSON.parse(
        ((afterSummary.content as readonly { readonly text?: string }[])[0]?.text ?? "{}"),
      ) as { readonly cached: boolean; readonly summary: { readonly fileCount: number } };
      expect(summaryPayload.cached).toBe(false);
      expect(summaryPayload.summary.fileCount).toBe(4);
    } finally {
      await client.close();
      await serverHandle.shutdown();
    }

    // CLI `refactor patch --patch-file ... --dry-run` and real commit
    const patchFilePath = path.join(outer, "cli-patch.json");
    fs.writeFileSync(
      patchFilePath,
      JSON.stringify({
        mode: "refactor",
        intent: "extract_function",
        operations: [
          { kind: "create", path: "src/cliAdded.ts", content: "export const fromCli = 1;\n" },
        ],
      }),
      "utf8",
    );

    let stdout = "";
    let stderr = "";
    const cliExit = await runCli(
      [
        "node",
        "refact-mcp",
        "refactor",
        "patch",
        repoDir,
        "--patch-file",
        patchFilePath,
        "--allow-exec",
        "--json",
      ],
      app,
      {
        writeStdout: (text) => {
          stdout += text;
        },
        writeStderr: (text) => {
          stderr += text;
        },
      },
    );
    expect(cliExit).toBe(0);
    expect(stderr).toBe("");
    const cliOutcome = JSON.parse(stdout) as { readonly status: string };
    expect(cliOutcome.status).toBe("committed");
    expect(fs.existsSync(path.join(repoDir, "src/cliAdded.ts"))).toBe(true);
  }, 60_000);
});
