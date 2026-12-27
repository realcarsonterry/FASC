import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import type { CliIo } from "../../src/adapters/cli/types.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import type { TsLocalCompilerProcessRunner } from "../../src/languages/typescript/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import { runProcess } from "../../src/platform/process/runProcess.js";
import { ok } from "../../src/shared/result.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import type { DoctorWorkspaceReport } from "../../src/workflows/analyze-workspace/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mustPath(raw: string) {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function createMemoryIo(): { readonly io: CliIo; readonly stdout: string[]; readonly stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      writeStdout: (chunk: string) => stdout.push(chunk),
      writeStderr: (chunk: string) => stderr.push(chunk),
    },
  };
}

async function initGitRepo(repoDir: string): Promise<void> {
  const git = async (args: readonly string[]) => {
    const res = await runProcess({
      command: "git",
      args,
      cwd: repoDir,
      envOverrides: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    if (!res.ok || res.value.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed`);
    }
  };
  await git(["init", "-b", "main"]);
  await git(["config", "user.name", "Test"]);
  await git(["config", "user.email", "test@example.com"]);
  await git(["config", "core.autocrlf", "false"]);
  await git(["add", "."]);
  await git(["commit", "--no-verify", "-m", "init"]);
}

function createSampleTsProject(repoDir: string): void {
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "node_modules", "typescript", "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "node_modules", "typescript", "package.json"),
    JSON.stringify({ name: "typescript", version: "5.5.3" }),
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, "node_modules", "typescript", "bin", "tsc"), "process.exit(0);\n", "utf8");
  fs.writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "preflight-demo", scripts: { test: "node tests/smoke.js" } }, null, 2),
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, "src", "index.ts"), "export const answer = 42;\n", "utf8");
  fs.writeFileSync(path.join(repoDir, ".gitignore"), "node_modules/\n", "utf8");
}

function assertExplainGatesProjectPlan(cliReport: DoctorWorkspaceReport): void {
  expect(cliReport.gatePlan).toBeDefined();
  expect(cliReport.gatePlan?.tier).toBe("tier0_static");
  const cliProject = cliReport.gatePlan?.projects[0];
  expect(cliProject).toMatchObject({ policyDisclosure: {
    originallyRequired: ["typecheck", "public_api", "architecture_fitness", "project_tests"],
    effectivelyRequired: null, resolution: "pending_runtime",
  } });
  expect(cliProject?.dependencyPlan.capabilities.staticResolution.status).toBe("available");
  expect(cliProject?.dependencyPlan.capabilities.runtimeResolution.status).toBe("partial");
  expect(cliProject?.toolchainPlan.localToolchainDetected).toBe(true);
  expect(cliProject?.toolchainPlan.localToolchainVersion).toBe("5.5.3");
  expect(cliProject?.toolchainPlan.localToolchainAuthorized).toBe(false);
  expect(cliProject?.testClassification.status).toBe("requires_selection");
  const testGate = cliProject?.gates.find((g) => g.gateId === "project_tests");
  expect(testGate?.necessity).toBe("required");
  expect(testGate?.readiness).toBe("needs_authorization");
  expect(testGate?.unverifiableItems.some((u) => /external\/managed services or network/i.test(u))).toBe(true);
  expect(testGate?.suggestedParams).toContain("--allow-exec");
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M30 30.1 unified Tier 0 preflight & gate explanation (CLI + MCP + write preflight)", () => {
  it("keeps legacy doctor --json output backward compatible when --explain-gates is omitted", async () => {
    const repoDir = makeTempDir("fasc-doctor-legacy-");
    createSampleTsProject(repoDir);

    const app = createApplication({ storageMode: "memory" });
    try {
      const mem = createMemoryIo();
      const code = await runCli(["node", "fasc", "doctor", repoDir, "--json"], app, mem.io);
      expect(code).toBe(0);
      const parsed = JSON.parse(mem.stdout.join("")) as Record<string, unknown>;
      expect("gatePlan" in parsed).toBe(false);
      expect(Object.keys(parsed).sort()).toEqual(["capabilities", "checks", "descriptor", "status"]);
    } finally {
      await app.dispose();
    }
  });

  it("produces identical Tier 0 gate plans across CLI doctor --explain-gates and MCP open_workspace with zero compiler spawns", async () => {
    const outer = makeTempDir("fasc-doctor-explain-");
    const repoDir = path.join(outer, "repo");
    createSampleTsProject(repoDir);
    await initGitRepo(repoDir);

    let compilerSpawns = 0;
    const countingRunner: TsLocalCompilerProcessRunner = async () => {
      compilerSpawns += 1;
      return ok({
        exitCode: 0,
        signal: null,
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        terminationReason: "completed",
        durationMs: 1,
      });
    };

    const app = createApplication({
      storageMode: "memory",
      languageAdapters: [
        createTypeScriptLanguageAdapter({ verification: { localCompilerRunner: countingRunner } }),
      ],
    });
    const mcp = createMcpServerInstance(app);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);

      // 1) CLI JSON & text output
      const cliJsonIo = createMemoryIo();
      const cliJsonCode = await runCli(
        ["node", "fasc", "doctor", repoDir, "--explain-gates", "--dependency-strategy", "node-path-readonly", "--json"],
        app,
        cliJsonIo.io,
      );
      expect(cliJsonCode).toBe(0);
      const cliReport = JSON.parse(cliJsonIo.stdout.join("")) as DoctorWorkspaceReport;
      assertExplainGatesProjectPlan(cliReport);

      const cliTextIo = createMemoryIo();
      await runCli(
        ["node", "fasc", "doctor", repoDir, "--explain-gates", "--dependency-strategy", "node-path-readonly"],
        app,
        cliTextIo.io,
      );
      const cliText = cliTextIo.stdout.join("");
      expect(cliText).toContain("Verification Gate Plan (tier=tier0_static");
      expect(cliText).toContain("static=available, runtime=partial, recovery=requires_authorization");
      expect(cliText).toContain("localDetected=true (5.5.3)");
      expect(cliText).toContain("status=requires_selection");

      // 2) MCP open_workspace with explainGates=true returns the exact same gatePlan structure
      const mcpRes = await client.callTool({
        name: "open_workspace",
        arguments: {
          workspacePath: repoDir,
          explainGates: true,
          dependencyStrategy: { kind: "node-path-readonly" },
        },
      });
      const textContent = (mcpRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "{}";
      const mcpJson = JSON.parse(textContent) as { gatePlan?: DoctorWorkspaceReport["gatePlan"] };
      expect(mcpJson.gatePlan).toEqual(cliReport.gatePlan);

      // 3) Strict Tier 0: zero local compiler spawns across all preflight runs
      expect(compilerSpawns).toBe(0);
    } finally {
      await client.close();
      await mcp.shutdown();
      await app.dispose();
    }
  }, 60_000);

  it("shares the same blocker source of truth between doctor --explain-gates and executeSafeRefactorStep preflight", async () => {
    const outer = makeTempDir("fasc-preflight-parity-");
    const repoDir = path.join(outer, "repo");
    const wtRoot = path.join(outer, "wt");
    fs.mkdirSync(wtRoot, { recursive: true });
    createSampleTsProject(repoDir);
    await initGitRepo(repoDir);

    const app = createApplication({
      storageMode: "memory",
      sandboxOptions: { managedTempRoot: wtRoot },
    });
    try {
      // Unauthorized explicit-install: doctor --explain-gates predicts block, and real write preflight blocks before creating any worktree
      const doctorRes = await app.doctorWorkspace({
        targetPath: repoDir,
        explainGates: true,
        dependencyStrategy: { kind: "explicit-install", packageManager: "npm" },
      });
      expect(doctorRes.ok).toBe(true);
      if (doctorRes.ok) {
        expect(doctorRes.value.gatePlan?.wouldBlockWrite).toBe(true);
        expect(
          doctorRes.value.gatePlan?.projects[0]?.writeBlockers.some(
            (b) => b.code === "EXECUTION_AUTHORIZATION_REQUIRED",
          ),
        ).toBe(true);
      }

      const src = fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8");
      const writeRes = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dependencyStrategy: { kind: "explicit-install", packageManager: "npm" },
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: mustPath("src/index.ts"),
              content: "export const answer = 43;\n",
              expectedBeforeFingerprint: computeContentFingerprint(src),
            },
          ],
        },
      });
      expect(writeRes.status).toBe("blocked");
      if (writeRes.status === "blocked") {
        expect(writeRes.reason.code).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
      }
      // Zero worktrees created
      expect(fs.readdirSync(wtRoot)).toEqual([]);
    } finally {
      await app.dispose();
    }
  });
});
