import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../src/languages/go/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import type { TsExternalProcessRunner } from "../../src/languages/typescript/public.js";
import type { ProcessExecutionOutput } from "../../src/platform/process/types.js";
import { err, ok } from "../../src/shared/result.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function gitExec(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "ignore" });
}

function procOk(stdout: string, overrides: Partial<ProcessExecutionOutput> = {}): ProcessExecutionOutput {
  return {
    exitCode: 0,
    signal: null,
    stdout,
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    outputTruncated: false,
    timedOut: false,
    aborted: false,
    terminationReason: "completed",
    durationMs: 5,
    ...overrides,
  };
}

function createTsGoPolyglotWorkspace(): { readonly repoDir: string; readonly stateDir: string } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m26-deadcode-e2e-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  fs.mkdirSync(path.join(repoDir, "web", "src"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "svc"), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, "web", "package.json"),
    JSON.stringify({ name: "web", version: "1.0.0" }, null, 2),
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "web", "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true },
      include: ["src/**/*.ts"],
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "web", "src", "index.ts"),
    "export function activeEntry(): number { return 1; }\nexport function unusedExport(): number { return 2; }\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "web", "src", "orphan.ts"),
    "export function forgottenLegacy(): string { return 'dead'; }\n",
    "utf8",
  );

  fs.writeFileSync(path.join(repoDir, "svc", "go.mod"), "module example.com/svc\n\ngo 1.22\n", "utf8");
  fs.writeFileSync(
    path.join(repoDir, "svc", "main.go"),
    "package main\nfunc main() {}\nfunc unusedGoFn() int { return 42 }\n",
    "utf8",
  );

  gitExec(repoDir, ["init", "-b", "main"]);
  gitExec(repoDir, ["config", "core.autocrlf", "false"]);
  gitExec(repoDir, ["config", "user.name", "Fasc M26"]);
  gitExec(repoDir, ["config", "user.email", "m26@fasc.local"]);
  gitExec(repoDir, ["add", "."]);
  gitExec(repoDir, ["commit", "-m", "chore: initial TS+Go workspace"]);
  return { repoDir, stateDir };
}

function parseMcpToolPayload(raw: unknown): Record<string, unknown> {
  const result = raw as { content?: readonly { type: string; text?: string }[]; isError?: boolean };
  expect(result.isError).not.toBe(true);
  const text = result.content?.[0]?.text ?? "";
  return JSON.parse(text) as Record<string, unknown>;
}

describe("M26 opt-in dead-code assessment E2E (CLI + MCP + readCache)", () => {
  it("runs 0 dead-code subprocesses by default, degrades missing Go tool locally on opt-in, and isolates MCP readCache", async () => {
    const { repoDir, stateDir } = createTsGoPolyglotWorkspace();

    const tsRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("5.42.1"));
      return ok(
        procOk(
          JSON.stringify({
            files: ["src/orphan.ts"],
            issues: [
              {
                file: "src/index.ts",
                exports: [{ name: "unusedExport", line: 2 }],
              },
            ],
          }),
          { exitCode: 1 },
        ),
      );
    });
    const goRunner = vi.fn<GoProcessRunner>(async () =>
      err({ code: "SPAWN_FAILED", message: "deadcode not installed" }),
    );

    const app = createApplication({
      storageMode: "memory",
      stateRoot: stateDir,
      languageAdapters: [
        createTypeScriptLanguageAdapter({ deadCode: { processRunner: tsRunner } }),
        createGoLanguageAdapter({ deadCode: { processRunner: goRunner } }),
      ],
    });

    try {
      // 1. Default CLI assess: 0 dead-code subprocesses spawned
      let defaultStdout = "";
      let defaultStderr = "";
      const defaultExit = await runCli(["node", "fasc", "assess", repoDir, "--json"], app, {
        writeStdout: (chunk) => {
          defaultStdout += chunk;
        },
        writeStderr: (chunk) => {
          defaultStderr += chunk;
        },
      });
      expect(defaultExit).toBe(0);
      expect(defaultStderr).toBe("");
      expect(tsRunner).toHaveBeenCalledTimes(0);
      expect(goRunner).toHaveBeenCalledTimes(0);

      const defaultReport = JSON.parse(defaultStdout) as {
        assessment: { summary: { byCategory: Record<string, number> }; deadCodeSummary?: unknown };
      };
      expect(defaultReport.assessment.deadCodeSummary).toBeUndefined();
      expect("dead_code_bloat" in defaultReport.assessment.summary.byCategory).toBe(false);

      // 2. CLI assess --include-dead-code: emits dead_code_bloat for TS & degrades missing Go deadcode cleanly
      let optInStdout = "";
      let optInText = "";
      const optInExit = await runCli(
        ["node", "fasc", "assess", repoDir, "--include-dead-code", "--json"],
        app,
        {
          writeStdout: (chunk) => {
            optInStdout += chunk;
          },
          writeStderr: () => {},
        },
      );
      expect(optInExit).toBe(0);
      const optInReport = JSON.parse(optInStdout) as {
        assessment: {
          summary: { byCategory: Record<string, number> };
          deadCodeSummary?: { totalFindings: number; affectedFiles: number };
          findings: readonly { category: string; id: string }[];
        };
        limitations: readonly string[];
      };
      expect(optInReport.assessment.summary.byCategory["dead_code_bloat"]).toBe(2);
      expect(optInReport.assessment.deadCodeSummary?.totalFindings).toBe(2);
      expect(
        optInReport.assessment.findings.some((f) => f.id === "debt:deadcode:web/src/orphan.ts"),
      ).toBe(true);
      expect(
        optInReport.limitations.some((l) => l.includes("deadcode") && l.includes("TOOL_NOT_AVAILABLE")),
      ).toBe(true);

      const textExit = await runCli(["node", "fasc", "assess", repoDir, "--include-dead-code"], app, {
        writeStdout: (chunk) => {
          optInText += chunk;
        },
        writeStderr: () => {},
      });
      expect(textExit).toBe(0);
      expect(optInText).toContain("Dead Code: 2 finding(s) across 2 file(s)");

      // 3. MCP assess_architecture: tool count remains 16 and readCache isolates includeDeadCode false vs true
      tsRunner.mockClear();
      goRunner.mockClear();

      const mcp = createMcpServerInstance(app);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "m26-e2e", version: "1.0.0" });
      await mcp.server.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        const tools = await client.listTools();
        expect(tools.tools).toHaveLength(16);
        expect(tools.tools.map((tool) => tool.name)).toEqual(
          expect.arrayContaining(["describe_patch_contract", "get_patch_fingerprint"]),
        );

        const callDefault = parseMcpToolPayload(
          await client.callTool({ name: "assess_architecture", arguments: { workspacePath: repoDir } }),
        );
        expect(callDefault["cached"]).toBe(false);
        expect(tsRunner).toHaveBeenCalledTimes(0);
        expect(goRunner).toHaveBeenCalledTimes(0);

        const callFalse = parseMcpToolPayload(
          await client.callTool({
            name: "assess_architecture",
            arguments: { workspacePath: repoDir, includeDeadCode: false },
          }),
        );
        expect(callFalse["cached"]).toBe(true);
        expect(tsRunner).toHaveBeenCalledTimes(0);

        const callTrue1 = parseMcpToolPayload(
          await client.callTool({
            name: "assess_architecture",
            arguments: { workspacePath: repoDir, includeDeadCode: true },
          }),
        );
        expect(callTrue1["cached"]).toBe(false);
        const trueAssessment = callTrue1["assessment"] as {
          summary: { byCategory: Record<string, number> };
          deadCodeSummary?: { totalFindings: number };
        };
        expect(trueAssessment.summary.byCategory["dead_code_bloat"]).toBe(2);
        expect(trueAssessment.deadCodeSummary?.totalFindings).toBe(2);
        const tsCallsAfterFirstTrue = tsRunner.mock.calls.length;
        expect(tsCallsAfterFirstTrue).toBeGreaterThan(0);

        const callTrue2 = parseMcpToolPayload(
          await client.callTool({
            name: "assess_architecture",
            arguments: { workspacePath: repoDir, includeDeadCode: true },
          }),
        );
        expect(callTrue2["cached"]).toBe(true);
        expect(tsRunner.mock.calls.length).toBe(tsCallsAfterFirstTrue);
      } finally {
        await client.close();
        await mcp.server.close();
      }
    } finally {
      await app.dispose();
    }
  });
});
