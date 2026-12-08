import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const FIXTURE_DIR = path.join(REPO_ROOT, "fixtures", "polyglot-ecommerce-sample");

const tempDirs: string[] = [];

function createTempPolyglotGitRepo(): { readonly repoDir: string; readonly stateDir: string } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-polyglot-e2e-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  fs.cpSync(FIXTURE_DIR, repoDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const git = (args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd: repoDir, stdio: "ignore" });
  };
  git(["init", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["config", "user.name", "Fasc Test"]);
  git(["config", "user.email", "test@fasc.local"]);
  git(["add", "."]);
  git(["commit", "-m", "chore: initial polyglot ecommerce fixture"]);
  return { repoDir, stateDir };
}

function sha256File(absPath: string): string {
  return computeContentFingerprint(fs.readFileSync(absPath, "utf8"));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("P6/M20A polyglot workspace E2E acceptance (fixtures/polyglot-ecommerce-sample)", () => {
  it("1) discover_workspace outputs language ratios, React/FastAPI/Docker fingerprints, honest supportLevels, unmanagedPaths, and 2 contracts (App + MCP + CLI)", async () => {
    const { repoDir, stateDir } = createTempPolyglotGitRepo();
    const app = createApplication({ storageMode: "file", stateRoot: stateDir });

    const discovered = await app.discoverWorkspace({ targetPath: repoDir });
    expect(discovered.ok).toBe(true);
    if (!discovered.ok) return;

    const report = discovered.value;
    expect(report.projects.map((p) => p.projectId)).toEqual([
      "python:backend",
      "typescript:frontend",
    ]);

    const langMap = new Map(report.stackInventory.languages.map((l) => [l.language, l]));
    expect(langMap.get("typescript")?.supportLevel).toBe("full_control_plane");
    expect(langMap.get("python")?.supportLevel).toBe("full_control_plane");
    expect(langMap.get("java")?.supportLevel).toBe("inventory_only");
    expect((langMap.get("java")?.ratio ?? 0) > 0).toBe(true);

    const fwIds = new Set(report.stackInventory.frameworks.map((f) => f.id));
    expect(fwIds.has("react")).toBe(true);
    expect(fwIds.has("fastapi")).toBe(true);
    expect(fwIds.has("docker")).toBe(true);
    expect(report.unmanagedPaths).toContain("deploy");
    expect(report.unmanagedPaths).toContain("legacy");
    expect(report.contracts.assets.map((a) => a.path)).toEqual([
      "contracts/orders.openapi.yaml",
      "contracts/schema.sql",
    ]);

    // Verify MCP discover_workspace + readCache hit
    const mcp = createMcpServerInstance(app);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "polyglot-e2e", version: "1.0.0" });
    await mcp.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const first = await client.callTool({
        name: "discover_workspace",
        arguments: { workspacePath: repoDir },
      });
      const firstText = (first.content as { text: string }[])[0]?.text ?? "";
      const firstJson = JSON.parse(firstText) as { cached: boolean; contracts: { assets: unknown[] } };
      expect(firstJson.cached).toBe(false);
      expect(firstJson.contracts.assets).toHaveLength(2);

      const second = await client.callTool({
        name: "discover_workspace",
        arguments: { workspacePath: repoDir },
      });
      const secondText = (second.content as { text: string }[])[0]?.text ?? "";
      const secondJson = JSON.parse(secondText) as { cached: boolean };
      expect(secondJson.cached).toBe(true);
    } finally {
      await client.close();
      await mcp.shutdown();
    }

    // Verify CLI discover --json
    let stdout = "";
    let stderr = "";
    const exitCode = await runCli(["node", "fasc", "discover", repoDir, "--json"], app, {
      writeStdout: (t) => {
        stdout += t;
      },
      writeStderr: (t) => {
        stderr += t;
      },
    });
    expect(exitCode, stderr).toBe(0);
    const cliJson = JSON.parse(stdout) as { projects: unknown[]; contracts: { assets: unknown[] } };
    expect(cliJson.projects).toHaveLength(2);
    expect(cliJson.contracts.assets).toHaveLength(2);
  });

  it("2) workspace-wide analyze & plan aggregate TS+Python with deterministic/inferred contract links and projectId-tagged ordered workOrders", async () => {
    const { repoDir, stateDir } = createTempPolyglotGitRepo();
    const app = createApplication({ storageMode: "file", stateRoot: stateDir });

    const analyzed = await app.analyzeWorkspace({ targetPath: repoDir });
    expect(analyzed.ok).toBe(true);
    if (!analyzed.ok) return;

    expect(analyzed.value.projectScope).toBe("workspace");
    expect(analyzed.value.workspaceSummary?.totalProjects).toBe(2);
    expect(analyzed.value.workspaceSummary?.succeededProjects).toBe(2);
    expect(analyzed.value.workspaceSummary?.failedProjects).toBe(0);
    expect(analyzed.value.byProject?.every((entry) => entry.status === "ok")).toBe(true);

    const links = analyzed.value.contractSummary?.impactLinks ?? [];
    expect(
      links.some(
        (l) =>
          l.confidence === "deterministic" &&
          l.projectId === "typescript:frontend" &&
          l.assetPath === "contracts/orders.openapi.yaml",
      ),
    ).toBe(true);
    expect(
      links.some(
        (l) =>
          l.confidence === "inferred" &&
          l.projectId === "python:backend" &&
          l.matchedSymbol === "/api/orders",
      ),
    ).toBe(true);
    expect(
      links.some(
        (l) =>
          l.confidence === "inferred" &&
          l.projectId === "python:backend" &&
          l.matchedSymbol === "orders",
      ),
    ).toBe(true);
    expect(analyzed.value.unknowns.summary.byCategory.cross_language_boundary).toBeGreaterThan(0);

    const planned = await app.planRefactor({ targetPath: repoDir });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    expect(planned.value.projectScope).toBe("workspace");
    expect(planned.value.workspaceSummary?.succeededProjects).toBe(2);
    const orders = planned.value.plan.workOrders;
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.every((o) => o.projectId !== undefined && o.language !== undefined)).toBe(true);
    expect(orders.some((o) => o.projectId === "typescript:frontend")).toBe(true);
    expect(orders.some((o) => o.projectId === "python:backend")).toBe(true);
    expect(
      orders.some((o) => o.prerequisites.some((p) => p.includes("contracts/orders.openapi.yaml"))),
    ).toBe(true);
  });

  it("3) isolates broken backend/pyproject.toml failure while frontend analysis and planning succeed completely", async () => {
    const { repoDir, stateDir } = createTempPolyglotGitRepo();
    fs.writeFileSync(path.join(repoDir, "backend", "pyproject.toml"), "[project\nname = \n", "utf8");
    const app = createApplication({ storageMode: "file", stateRoot: stateDir });

    const analyzed = await app.analyzeWorkspace({ targetPath: repoDir });
    expect(analyzed.ok).toBe(true);
    if (!analyzed.ok) return;

    expect(analyzed.value.workspaceSummary?.succeededProjects).toBe(1);
    expect(analyzed.value.workspaceSummary?.failedProjects).toBe(1);
    const fe = analyzed.value.byProject?.find((p) => p.projectId === "typescript:frontend");
    const be = analyzed.value.byProject?.find((p) => p.projectId === "python:backend");
    expect(fe?.status).toBe("ok");
    if (fe?.status === "ok") {
      expect(fe.dependencyGraph.summary.fileCount).toBe(3);
    }
    expect(be?.status).toBe("error");
    if (be?.status === "error") {
      expect(be.error.message).toContain("pyproject.toml");
    }

    const planned = await app.planRefactor({ targetPath: repoDir });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.value.workspaceSummary?.succeededProjects).toBe(1);
    expect(planned.value.workspaceSummary?.failedProjects).toBe(1);
  });

  it("4) blocks cross-project patches with CROSS_PROJECT_PATCH_BLOCKED and unapproved shared contract edits with CONTRACT_IMPACT_WARNING", async () => {
    const { repoDir, stateDir } = createTempPolyglotGitRepo();
    const app = createApplication({ storageMode: "file", stateRoot: stateDir });

    const crossOutcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      dryRun: true,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          { kind: "create", path: "frontend/src/extra.ts", content: "export const extra = 1;\n" },
          { kind: "create", path: "backend/src/orders/extra.py", content: "EXTRA = 1\n" },
        ],
      },
    });
    expect(crossOutcome.status).toBe("blocked");
    if (crossOutcome.status === "blocked") {
      expect(crossOutcome.reason.code).toBe("CROSS_PROJECT_PATCH_BLOCKED");
    }

    const contractAbs = path.join(repoDir, "contracts", "orders.openapi.yaml");
    const contractOutcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      dryRun: true,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: "contracts/orders.openapi.yaml",
            expectedBeforeFingerprint: sha256File(contractAbs),
            content: fs.readFileSync(contractAbs, "utf8") + "# updated\n",
          },
        ],
      },
    });
    expect(contractOutcome.status).toBe("blocked");
    if (contractOutcome.status === "blocked") {
      expect(contractOutcome.reason.code).toBe("CONTRACT_IMPACT_WARNING");
      expect(contractOutcome.reason.message).toContain("typescript:frontend");
      expect(contractOutcome.reason.message).toContain("python:backend");
    }
  });

  it("5) applies independent per-projectId verified patches to frontend (TS) and backend (Python), commits, and safely rolls back each", async () => {
    const { repoDir, stateDir } = createTempPolyglotGitRepo();
    const app = createApplication({ storageMode: "file", stateRoot: stateDir });

    // A) Patch frontend (TypeScript) via explicit projectId
    const tsFileRel = "frontend/src/pricing.ts";
    const tsFileAbs = path.join(repoDir, tsFileRel);
    const originalTs = fs.readFileSync(tsFileAbs, "utf8");
    const tsOutcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      projectId: "typescript:frontend",
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "extract_function",
        operations: [
          {
            kind: "replace_full",
            path: tsFileRel,
            expectedBeforeFingerprint: sha256File(tsFileAbs),
            content:
              'function toDollars(amountCents: number): string {\n  return (amountCents / 100).toFixed(2);\n}\n\nexport function formatCents(amountCents: number): string {\n  return `$${toDollars(amountCents)}`;\n}\n',
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "polyglot-e2e",
        reason: "Verify frontend subproject test cwd and execution.",
      },
      commitMessage: "refactor(frontend): extract toDollars helper",
    });
    expect(tsOutcome.status, JSON.stringify(tsOutcome)).toBe("committed");
    if (tsOutcome.status !== "committed") return;
    const tsTestsGate = tsOutcome.gateReport.gates.find((g) => g.gateId === "project_tests");
    expect(tsTestsGate?.status).toBe("passed");
    expect(fs.readFileSync(tsFileAbs, "utf8")).toContain("toDollars");

    // B) Patch backend (Python) via explicit projectId
    const pyFileRel = "backend/src/orders/repository.py";
    const pyFileAbs = path.join(repoDir, pyFileRel);
    const originalPy = fs.readFileSync(pyFileAbs, "utf8");
    const pyOutcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      projectId: "python:backend",
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "extract_function",
        operations: [
          {
            kind: "replace_full",
            path: pyFileRel,
            expectedBeforeFingerprint: sha256File(pyFileAbs),
            content:
              'ORDERS_SELECT_SQL = "SELECT id, amount_cents FROM orders"\n\n\ndef _sum_amounts(amounts: list[int]) -> int:\n    return sum(amounts)\n\n\ndef build_orders_query() -> str:\n    return ORDERS_SELECT_SQL\n\n\ndef calculate_order_total(amounts: list[int]) -> int:\n    return _sum_amounts(amounts)\n',
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "polyglot-e2e",
        reason: "Verify backend subproject test cwd and PYTHONPATH.",
      },
      commitMessage: "refactor(backend): extract _sum_amounts helper",
    });
    expect(pyOutcome.status, JSON.stringify(pyOutcome)).toBe("committed");
    if (pyOutcome.status !== "committed") return;
    expect(fs.readFileSync(pyFileAbs, "utf8")).toContain("_sum_amounts");

    // C) Independently roll back backend then frontend
    const pyRollback = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: pyOutcome.evidenceId,
      apply: true,
    });
    expect(pyRollback.ok, JSON.stringify(pyRollback)).toBe(true);
    expect(fs.readFileSync(pyFileAbs, "utf8").replace(/\r\n/g, "\n")).toBe(
      originalPy.replace(/\r\n/g, "\n"),
    );
    expect(fs.readFileSync(tsFileAbs, "utf8")).toContain("toDollars");

    const tsRollback = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: tsOutcome.evidenceId,
      apply: true,
    });
    expect(tsRollback.ok, JSON.stringify(tsRollback)).toBe(true);
    expect(fs.readFileSync(tsFileAbs, "utf8").replace(/\r\n/g, "\n")).toBe(
      originalTs.replace(/\r\n/g, "\n"),
    );
  }, 60_000);
});
