import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";

const FIXTURE_DIR = path.resolve("fixtures/polyglot-ecommerce-sample");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function gitExec(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "ignore" });
}

function createPolyglotGitWorkspace(): { readonly repoDir: string; readonly stateDir: string } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m24-sarif-e2e-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  fs.cpSync(FIXTURE_DIR, repoDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "frontend", "src", "checkout.ts"),
    "export function applyCoupon(raw: string): number { return raw.length * 10; }\n",
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, ".gitignore"), "reports/\n", "utf8");

  gitExec(repoDir, ["init", "-b", "main"]);
  gitExec(repoDir, ["config", "core.autocrlf", "false"]);
  gitExec(repoDir, ["config", "user.name", "Fasc M24"]);
  gitExec(repoDir, ["config", "user.email", "m24@fasc.local"]);
  gitExec(repoDir, ["add", "."]);
  gitExec(repoDir, ["commit", "-m", "chore: baseline polyglot workspace"]);
  return { repoDir, stateDir };
}

function buildSampleSarif(includeExtraFinding: boolean): string {
  const results: unknown[] = [
    {
      ruleId: "ts/unsafe-checkout-eval",
      level: "error",
      message: { text: "Untrusted coupon expression reaches eval (CWE-95)." },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "frontend/src/checkout.ts" },
            region: { startLine: 1, startColumn: 1 },
          },
        },
      ],
    },
    {
      ruleId: "py/sql-injection",
      level: "error",
      message: { text: "Raw SQL concatenation in repository (CWE-89)." },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "backend/src/orders/repository.py" },
            region: { startLine: 5, startColumn: 1 },
          },
        },
      ],
    },
    // Outside-workspace path must be dropped silently with 0 host path leak
    {
      ruleId: "sec/outside-leak",
      level: "error",
      message: { text: "Outside workspace leak check." },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "file:///etc/passwd" },
          },
        },
      ],
    },
  ];
  if (includeExtraFinding) {
    results.push({
      ruleId: "ts/ssrf-client",
      level: "error",
      message: { text: "Unvalidated URL in order client (CWE-918)." },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "frontend/src/orderClient.ts" },
            region: { startLine: 4, startColumn: 1 },
          },
        },
      ],
    });
  }

  return JSON.stringify(
    {
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "Opengrep",
              version: "1.4.0",
              rules: [
                { id: "ts/unsafe-checkout-eval", properties: { tags: ["security", "CWE-95"] } },
                { id: "py/sql-injection", properties: { tags: ["security", "CWE-89"] } },
                { id: "ts/ssrf-client", properties: { tags: ["security", "CWE-918"] } },
              ],
            },
          },
          results,
        },
      ],
    },
    null,
    2,
  );
}

function parseToolJson(res: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const blocks = res.content as readonly { readonly type: string; readonly text?: string }[];
  const text = blocks.find((b) => b.type === "text")?.text;
  if (text === undefined) throw new Error("Missing text block in MCP tool response");
  return JSON.parse(text) as Record<string, unknown>;
}

describe("M24 E2E: Tier 0 SARIF ingestion across polyglot CLI & MCP with readCache bypass", () => {
  it("integrates SARIF findings into CLI assess/plan and bypasses MCP readCache when gitignored SARIF changes", async () => {
    const { repoDir, stateDir } = createPolyglotGitWorkspace();
    const reportsDir = path.join(repoDir, "reports");
    fs.mkdirSync(reportsDir, { recursive: true });
    const sarifFile = path.join(reportsDir, "scan.sarif");
    fs.writeFileSync(sarifFile, buildSampleSarif(false), "utf8");

    const app = createApplication({ storageMode: "file", stateRoot: stateDir });
    try {
      // 1. CLI baseline assess without --sarif must omit externalFindingsSummary & external_finding
      let baseOut = "";
      let baseErr = "";
      const baseCode = await runCli(["node", "fasc", "assess", repoDir, "--json"], app, {
        writeStdout: (c) => {
          baseOut += c;
        },
        writeStderr: (c) => {
          baseErr += c;
        },
      });
      expect(baseErr).toBe("");
      expect(baseCode).toBe(0);
      const baseReport = JSON.parse(baseOut) as {
        readonly assessment: {
          readonly summary: { readonly byCategory: Record<string, number> };
          readonly externalFindingsSummary?: unknown;
        };
      };
      expect("externalFindingsSummary" in baseReport.assessment).toBe(false);
      expect("external_finding" in baseReport.assessment.summary.byCategory).toBe(false);

      // 2. CLI assess --sarif
      let assessOut = "";
      let assessErr = "";
      const assessCode = await runCli(
        ["node", "fasc", "assess", repoDir, "--sarif", "reports/scan.sarif", "--json"],
        app,
        {
          writeStdout: (c) => {
            assessOut += c;
          },
          writeStderr: (c) => {
            assessErr += c;
          },
        },
      );
      expect(assessErr).toBe("");
      expect(assessCode).toBe(0);
      expect(assessOut).not.toContain("/etc/passwd");
      const assessReport = JSON.parse(assessOut) as {
        readonly assessment: {
          readonly summary: { readonly byCategory: Record<string, number> };
          readonly externalFindingsSummary: { readonly totalFindings: number; readonly affectedFiles: number };
        };
        readonly limitations: readonly string[];
      };
      expect(assessReport.assessment.summary.byCategory["external_finding"]).toBe(2);
      expect(assessReport.assessment.externalFindingsSummary.totalFindings).toBe(2);
      expect(
        assessReport.limitations.some((l) =>
          l.includes("Dropped 1 SARIF finding(s) referencing paths outside workspace boundary."),
        ),
      ).toBe(true);

      // 3. CLI plan --sarif generates wo-lock-ext-* + wo-ext-* per owning project without cross-project duplication
      let planOut = "";
      let planErr = "";
      const planCode = await runCli(
        ["node", "fasc", "plan", repoDir, "--sarif", "reports/scan.sarif", "--json"],
        app,
        {
          writeStdout: (c) => {
            planOut += c;
          },
          writeStderr: (c) => {
            planErr += c;
          },
        },
      );
      expect(planErr).toBe("");
      expect(planCode).toBe(0);
      const planReport = JSON.parse(planOut) as {
        readonly plan: {
          readonly workOrders: readonly {
            readonly orderId: string;
            readonly recommendedMode: string;
            readonly projectId?: string;
            readonly targetFiles: readonly string[];
          }[];
        };
      };
      const extOrders = planReport.plan.workOrders.filter((wo) => wo.orderId.includes(":wo-ext-"));
      const lockExtOrders = planReport.plan.workOrders.filter((wo) =>
        wo.orderId.includes(":wo-lock-ext-"),
      );
      expect(extOrders).toHaveLength(2);
      expect(
        lockExtOrders.some(
          (wo) =>
            wo.recommendedMode === "lock_behavior" &&
            wo.targetFiles.includes("frontend/src/checkout.ts"),
        ),
      ).toBe(true);
      expect(
        lockExtOrders.some((wo) => wo.targetFiles.includes("backend/src/orders/repository.py")),
      ).toBe(false);

      // 4. MCP 14-tool invariant & readCache bypass on gitignored SARIF update
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const mcpServer = createMcpServerInstance(app);
      const client = new Client({ name: "m24-e2e-client", version: "1.0.0" });
      await mcpServer.server.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        const listed = await client.listTools();
        expect(listed.tools).toHaveLength(14);

        // Without sarifPaths: readCache hits on second call
        const a1 = parseToolJson(
          await client.callTool({ name: "assess_architecture", arguments: { workspacePath: repoDir } }),
        );
        const a2 = parseToolJson(
          await client.callTool({ name: "assess_architecture", arguments: { workspacePath: repoDir } }),
        );
        expect(a1["cached"]).toBe(false);
        expect(a2["cached"]).toBe(true);

        // With sarifPaths: bypasses readCache even though git working tree is clean (.gitignore)
        const s1 = parseToolJson(
          await client.callTool({
            name: "assess_architecture",
            arguments: { workspacePath: repoDir, sarifPaths: ["reports/scan.sarif"] },
          }),
        );
        expect(s1["cached"]).toBe(false);
        expect(
          (s1["assessment"] as { externalFindingsSummary: { totalFindings: number } })
            .externalFindingsSummary.totalFindings,
        ).toBe(2);

        // Mutate gitignored SARIF file in-place; second call MUST NOT serve stale cached data
        fs.writeFileSync(sarifFile, buildSampleSarif(true), "utf8");
        const s2 = parseToolJson(
          await client.callTool({
            name: "assess_architecture",
            arguments: { workspacePath: repoDir, sarifPaths: ["reports/scan.sarif"] },
          }),
        );
        expect(s2["cached"]).toBe(false);
        expect(
          (s2["assessment"] as { externalFindingsSummary: { totalFindings: number } })
            .externalFindingsSummary.totalFindings,
        ).toBe(3);

        // Also verify generate_refactor_plan with sarifPaths bypasses readCache and sees all 3 findings
        const p1 = parseToolJson(
          await client.callTool({
            name: "generate_refactor_plan",
            arguments: { workspacePath: repoDir, sarifPaths: ["reports/scan.sarif"] },
          }),
        );
        expect(p1["cached"]).toBe(false);
        const p1Orders = (p1["plan"] as { workOrders: { orderId: string }[] }).workOrders;
        expect(p1Orders.filter((wo) => wo.orderId.includes(":wo-ext-"))).toHaveLength(3);
      } finally {
        await client.close();
        await mcpServer.server.close();
      }
    } finally {
      await app.dispose();
    }
  }, 45_000);
});
