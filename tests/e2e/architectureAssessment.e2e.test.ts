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

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function gitExec(cwd: string, args: readonly string[], extraEnv?: Readonly<Record<string, string>>): void {
  execFileSync("git", [...args], {
    cwd,
    stdio: "ignore",
    env: { ...process.env, ...extraEnv },
  });
}

function generateBigTsModule(fnName: string, version: number): string {
  const branches: string[] = [];
  for (let i = 0; i < 20; i += 1) {
    branches.push(`  if (code === ${i}) { total += ${i + version}; }`);
  }
  const helpers: string[] = [];
  for (let i = 0; i < 65; i += 1) {
    helpers.push(`const STEP_${i} = ${i + version};`);
  }
  return [
    ...helpers,
    `export function ${fnName}(code: number): number {`,
    "  let total = STEP_0;",
    ...branches,
    "  return total;",
    "}",
    "",
  ].join("\n");
}

function createMixedEvolutionRepo(): { readonly repoDir: string; readonly stateDir: string } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m20b-e2e-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  fs.mkdirSync(path.join(repoDir, "frontend", "src", "orders"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "frontend", "src", "legacy"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "backend", "app"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "contracts"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "assets"), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, "frontend", "tsconfig.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true }, include: ["src/**/*.ts"] }, null, 2),
  );
  fs.writeFileSync(path.join(repoDir, "frontend", "package.json"), JSON.stringify({ name: "web-app", version: "1.0.0", type: "module" }, null, 2));
  fs.writeFileSync(path.join(repoDir, "backend", "pyproject.toml"), '[project]\nname = "orders-api"\nversion = "0.1.0"\n');
  fs.writeFileSync(
    path.join(repoDir, "contracts", "orders.openapi.yaml"),
    "openapi: 3.0.3\ninfo:\n  title: Orders\n  version: 1.0.0\npaths:\n  /api/orders:\n    post:\n      summary: Create order\n",
  );

  // Dormant big file committed 200 days ago (outside 90-day evolution window)
  fs.writeFileSync(path.join(repoDir, "frontend", "src", "legacy", "dormantCatalog.ts"), generateBigTsModule("computeDormantCatalog", 1));
  fs.writeFileSync(path.join(repoDir, "frontend", "src", "orders", "orderApi.ts"), generateBigTsModule("submitOrderApi", 1));
  fs.writeFileSync(
    path.join(repoDir, "backend", "app", "orders.py"),
    'ENDPOINT = "/api/orders"\n\ndef create_order(amount: int) -> int:\n    return amount + 1\n',
  );
  // Real binary asset to verify --numstat `- - path` never produces NaN
  fs.writeFileSync(path.join(repoDir, "assets", "logo.bin"), Buffer.from([0x00, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  gitExec(repoDir, ["init", "-b", "main"]);
  gitExec(repoDir, ["config", "core.autocrlf", "false"]);
  gitExec(repoDir, ["config", "user.name", "Fasc E2E"]);
  gitExec(repoDir, ["config", "user.email", "e2e@fasc.local"]);

  const oldDate = new Date(Date.now() - 200 * 86_400_000).toISOString();
  gitExec(repoDir, ["add", "."]);
  gitExec(repoDir, ["commit", "-m", "chore: initial dormant baseline"], {
    GIT_AUTHOR_DATE: oldDate,
    GIT_COMMITTER_DATE: oldDate,
  });

  // 5 recent commits co-modifying frontend/src/orders/orderApi.ts and backend/app/orders.py
  for (let round = 2; round <= 6; round += 1) {
    fs.writeFileSync(
      path.join(repoDir, "frontend", "src", "orders", "orderApi.ts"),
      `// endpoint /api/orders v${round}\n${generateBigTsModule("submitOrderApi", round)}`,
    );
    fs.writeFileSync(
      path.join(repoDir, "backend", "app", "orders.py"),
      `ENDPOINT = "/api/orders"\n\ndef create_order(amount: int) -> int:\n    return amount + ${round}\n`,
    );
    if (round === 3) {
      fs.writeFileSync(path.join(repoDir, "assets", "logo.bin"), Buffer.from([0x00, 0x01, 0x02, round]));
    }
    const commitDate = new Date(Date.now() - (7 - round) * 86_400_000).toISOString();
    gitExec(repoDir, ["add", "."]);
    gitExec(repoDir, ["commit", "-m", `feat(orders): sync frontend and backend v${round}`], {
      GIT_AUTHOR_DATE: commitDate,
      GIT_COMMITTER_DATE: commitDate,
    });
  }

  // 1 bulk formatting commit touching 55 files (must be skipped by >50-file noise guard)
  fs.mkdirSync(path.join(repoDir, "docs", "bulk"), { recursive: true });
  for (let i = 0; i < 55; i += 1) {
    fs.writeFileSync(path.join(repoDir, "docs", "bulk", `doc_${i}.md`), `# doc ${i}\n`);
  }
  gitExec(repoDir, ["add", "."]);
  gitExec(repoDir, ["commit", "-m", "style: bulk docs formatting (55 files)"]);

  return { repoDir, stateDir };
}

describe("P7/M20B architecture assessment & Git evolution E2E", () => {
  it("1) detects cross-language co-change, skips >50-file bulk commit, and prioritizes active hotspot over dormant file in assess_architecture (App/CLI/MCP) and planRefactor", async () => {
    const { repoDir, stateDir } = createMixedEvolutionRepo();
    const app = createApplication({ storageMode: "file", stateRoot: stateDir });

    const assessRes = await app.assessArchitecture({ targetPath: repoDir, sinceDays: 90 });
    expect(assessRes.ok).toBe(true);
    if (!assessRes.ok) return;

    const report = assessRes.value;
    expect(report.projectScope).toBe("workspace");
    expect(report.evolution.available).toBe(true);
    expect(report.evolution.skippedBulkCommitCount).toBeGreaterThanOrEqual(1);

    // 1. Cross-language co-change pair detected accurately
    const crossLangPair = report.evolution.coChangePairs.find(
      (p) =>
        p.isCrossLanguage &&
        ((p.fileA === "backend/app/orders.py" && p.fileB === "frontend/src/orders/orderApi.ts") ||
          (p.fileB === "backend/app/orders.py" && p.fileA === "frontend/src/orders/orderApi.ts")),
    );
    expect(crossLangPair).toBeDefined();
    expect(crossLangPair?.coChangeCount).toBe(5);
    expect(crossLangPair?.couplingRatio).toBe(1);

    // Binary file churn parsed safely with zero NaN
    const binChurn = report.evolution.fileChurn.find((f) => f.file === "assets/logo.bin");
    expect(binChurn).toBeDefined();
    expect(binChurn?.addedLines).toBe(0);
    expect(Number.isNaN(binChurn?.churnScore)).toBe(false);

    // Module rollup keeps frontend/src/orders and frontend/src/legacy distinct
    const moduleIds = report.moduleDependencies.modules.map((m) => m.moduleId);
    expect(moduleIds).toContain("frontend/src/orders");
    expect(moduleIds).toContain("frontend/src/legacy");

    // 2. High-churn file ranks strictly above dormant file in assessment findings
    const activeFinding = report.assessment.findings.find(
      (f) => f.category === "complexity_hotspot" && f.files.includes("frontend/src/orders/orderApi.ts" as never),
    );
    const dormantFinding = report.assessment.findings.find(
      (f) => f.category === "complexity_hotspot" && f.files.includes("frontend/src/legacy/dormantCatalog.ts" as never),
    );
    expect(activeFinding).toBeDefined();
    expect(dormantFinding).toBeDefined();
    expect(activeFinding!.priorityScore).toBeGreaterThan(dormantFinding!.priorityScore);
    expect(report.assessment.findings[0]?.files).toContain("frontend/src/orders/orderApi.ts");

    // 3. planRefactor workOrders place high-churn orderApi.ts at Top priority (#1) ahead of dormantCatalog.ts
    const planRes = await app.planRefactor({ targetPath: repoDir });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;
    const workOrders = planRes.value.plan.workOrders;
    expect(workOrders.length).toBeGreaterThanOrEqual(2);
    expect(workOrders[0]?.targetFiles).toEqual(["frontend/src/orders/orderApi.ts"]);

    // 4. Verify CLI `assess --json` and text output
    let stdoutJson = "";
    let stderr = "";
    const cliCode = await runCli(["node", "fasc", "assess", repoDir, "--since-days", "90", "--json"], app, {
      writeStdout: (t) => { stdoutJson += t; },
      writeStderr: (t) => { stderr += t; },
    });
    expect(cliCode).toBe(0);
    expect(stderr).toBe("");
    const parsedCli = JSON.parse(stdoutJson) as { evolution: { available: boolean }; assessment: { summary: { totalFindings: number } } };
    expect(parsedCli.evolution.available).toBe(true);
    expect(parsedCli.assessment.summary.totalFindings).toBeGreaterThan(0);

    // 5. Verify MCP `assess_architecture` cache miss -> hit and zero host path leak
    const mcp = createMcpServerInstance(app);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "assess-e2e", version: "1.0.0" });
    await mcp.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const first = await client.callTool({ name: "assess_architecture", arguments: { workspacePath: repoDir, sinceDays: 90 } });
      expect(first.isError).not.toBe(true);
      const firstText = (first.content as { text: string }[])[0]?.text ?? "";
      expect(firstText).not.toContain(repoDir);
      expect(JSON.parse(firstText).cached).toBe(false);

      const second = await client.callTool({ name: "assess_architecture", arguments: { workspacePath: repoDir, sinceDays: 90 } });
      expect(second.isError).not.toBe(true);
      const secondText = (second.content as { text: string }[])[0]?.text ?? "";
      expect(JSON.parse(secondText).cached).toBe(true);
    } finally {
      await client.close();
      await mcp.shutdown();
    }
  }, 60_000);

  it("2) degrades gracefully without crashing on non-Git directories and shallow Git clones", async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m20b-nongit-"));
    tempDirs.push(baseDir);
    const nonGitDir = path.join(baseDir, "plain-project");
    const stateDir = path.join(baseDir, "state");
    fs.mkdirSync(path.join(nonGitDir, "src"), { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(nonGitDir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true }, include: ["src/**/*.ts"] }),
    );
    fs.writeFileSync(path.join(nonGitDir, "src", "app.ts"), generateBigTsModule("runPlainApp", 1));

    const app = createApplication({ storageMode: "file", stateRoot: stateDir });
    const res = await app.assessArchitecture({ targetPath: nonGitDir });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.evolution.available).toBe(false);
    expect(res.value.evolution.degradedReason).toBe("NOT_A_GIT_REPOSITORY");
    expect(res.value.limitations.some((l) => l.includes("NOT_A_GIT_REPOSITORY"))).toBe(true);

    // CLI text output succeeds on non-Git workspace
    let textOut = "";
    const code = await runCli(["node", "fasc", "assess", nonGitDir], app, {
      writeStdout: (t) => { textOut += t; },
      writeStderr: () => {},
    });
    expect(code).toBe(0);
    expect(textOut).toContain("NOT_A_GIT_REPOSITORY");

    // Shallow Git repository graceful degradation (write HEAD SHA to .git/shallow — standard Git shallow boundary format)
    const { repoDir: shallowDir } = createMixedEvolutionRepo();
    const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: shallowDir, encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(shallowDir, ".git", "shallow"), `${headSha}\n`, "utf8");
    expect(execFileSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: shallowDir, encoding: "utf8" }).trim()).toBe("true");

    const shallowRes = await app.assessArchitecture({ targetPath: shallowDir });
    expect(shallowRes.ok).toBe(true);
    if (!shallowRes.ok) return;
    expect(shallowRes.value.evolution.available).toBe(false);
    expect(shallowRes.value.evolution.degradedReason).toBe("SHALLOW_REPOSITORY");
    expect(shallowRes.value.limitations.some((l) => l.includes("SHALLOW_REPOSITORY"))).toBe(true);
  }, 60_000);
});
