import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpServerInstance } from "../../src/adapters/mcp/index.js";
import { createApplication } from "../../src/composition/createApplication.js";
import { createWorkflowPorts } from "../../src/composition/createWorkflowPorts.js";
import type {
  ExternalCheckProviderPort,
  ExternalDiagnosticItem,
} from "../../src/languages/contracts/public.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../src/languages/go/public.js";
import { createLanguageRegistry } from "../../src/languages/registry/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import type { TsExternalProcessRunner } from "../../src/languages/typescript/public.js";
import { createSandboxManager } from "../../src/modules/sandbox/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import type { ProcessExecutionOutput } from "../../src/platform/process/types.js";
import { err, ok } from "../../src/shared/result.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../src/shared/workspacePath.js";
import { createInMemoryEvidenceStore } from "../../src/workflows/evidence/index.js";
import { executeSafeRefactorStep } from "../../src/workflows/execute-safe-step/index.js";

const POLYGLOT_FIXTURE = path.resolve("fixtures/polyglot-ecommerce-sample");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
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

function parseMcpJson(raw: unknown): Record<string, unknown> {
  const result = raw as { content?: readonly { type: string; text?: string }[]; isError?: boolean };
  expect(result.isError).not.toBe(true);
  return JSON.parse(result.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

function snapshotRepoFiles(repoDir: string): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) {
        map.set(path.relative(repoDir, abs).split(path.sep).join("/"), fs.readFileSync(abs));
      }
    }
  };
  walk(repoDir);
  return map;
}

function probeHostRealTools(): readonly { readonly tool: "oxlint" | "ruff" | "golangci-lint"; readonly version: string }[] {
  const found: { readonly tool: "oxlint" | "ruff" | "golangci-lint"; readonly version: string }[] = [];
  for (const tool of ["oxlint", "ruff", "golangci-lint"] as const) {
    try {
      const out = execFileSync(tool, ["--version"], {
        encoding: "utf8",
        timeout: 4_000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (out.length > 0) found.push({ tool, version: out });
    } catch {
      // Not installed on host
    }
  }
  return found;
}

const INSTALLED_REAL_TOOLS = probeHostRealTools();

describe("M27 v2.2 External Tooling Control Plane E2E (4 Scenarios)", () => {
  it("Scenario 1: SARIF 2.1 -> Assess -> Plan loop with traversal drop, 0 host path leak, and MCP cache bypass", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m27-s1-"));
    tempDirs.push(outer);
    const repoDir = path.join(outer, "repo");
    const stateDir = path.join(outer, "state");
    fs.cpSync(POLYGLOT_FIXTURE, repoDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "frontend", "src", "checkout.ts"),
      "export function applyCoupon(code: string): number { return code.length * 5; }\n",
      "utf8",
    );
    fs.writeFileSync(path.join(repoDir, ".gitignore"), "reports/\n", "utf8");
    runGit(repoDir, ["init", "-b", "main"]);
    runGit(repoDir, ["config", "core.autocrlf", "false"]);
    runGit(repoDir, ["config", "user.name", "M27 E2E"]);
    runGit(repoDir, ["config", "user.email", "m27@fasc.local"]);
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "chore: baseline"]);

    const sarifPath = path.join(repoDir, "reports", "findings.sarif");
    fs.mkdirSync(path.dirname(sarifPath), { recursive: true });
    const makeSarif = (extraTsFinding: boolean): string => {
      const results: unknown[] = [
        {
          ruleId: "sec/ts-eval-coupon",
          level: "error",
          message: { text: "Untrusted coupon input reaches eval (CWE-95)." },
          locations: [{ physicalLocation: { artifactLocation: { uri: "frontend/src/checkout.ts" }, region: { startLine: 1 } } }],
        },
        {
          ruleId: "sec/py-sql-concat",
          level: "error",
          message: { text: "Unsanitized SQL query concatenation (CWE-89)." },
          locations: [{ physicalLocation: { artifactLocation: { uri: "backend/src/orders/repository.py" }, region: { startLine: 4 } } }],
        },
        {
          ruleId: "sec/traversal-escape",
          level: "error",
          message: { text: "Traversal URI must be dropped silently." },
          locations: [{ physicalLocation: { artifactLocation: { uri: "../../etc/passwd" } } }],
        },
        {
          ruleId: "sec/abs-escape",
          level: "error",
          message: { text: "Absolute host URI must be dropped silently." },
          locations: [{ physicalLocation: { artifactLocation: { uri: "file:///etc/passwd" } } }],
        },
      ];
      if (extraTsFinding) {
        results.push({
          ruleId: "sec/ts-ssrf-client",
          level: "error",
          message: { text: "Unvalidated outbound URL (CWE-918)." },
          locations: [{ physicalLocation: { artifactLocation: { uri: "frontend/src/orderClient.ts" }, region: { startLine: 2 } } }],
        });
      }
      return JSON.stringify({
        version: "2.1.0",
        runs: [{ tool: { driver: { name: "Opengrep", version: "1.5.0", rules: [] } }, results }],
      });
    };
    fs.writeFileSync(sarifPath, makeSarif(false), "utf8");

    const app = createApplication({ storageMode: "memory", stateRoot: stateDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcp = createMcpServerInstance(app);
    const client = new Client({ name: "m27-s1-client", version: "2.2.0" });
    await mcp.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const tools = await client.listTools();
      expect(tools.tools).toHaveLength(16);
      expect(tools.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(["describe_patch_contract", "get_patch_fingerprint"]),
      );

      const assess1 = parseMcpJson(
        await client.callTool({
          name: "assess_architecture",
          arguments: { workspacePath: repoDir, sarifPaths: ["reports/findings.sarif"] },
        }),
      );
      const assess1Text = JSON.stringify(assess1);
      expect(assess1Text).not.toContain("etc/passwd");
      expect(assess1Text).not.toContain(outer);
      const assessment1 = assess1["assessment"] as {
        readonly findings: readonly { readonly category: string; readonly id: string }[];
        readonly externalFindingsSummary?: { readonly totalFindings: number };
      };
      expect(assessment1.findings.some((f) => f.category === "external_finding")).toBe(true);

      const plan1 = parseMcpJson(
        await client.callTool({
          name: "generate_refactor_plan",
          arguments: { workspacePath: repoDir, sarifPaths: ["reports/findings.sarif"] },
        }),
      );
      const planBody = plan1["plan"] as {
        readonly workOrders: readonly { readonly orderId: string }[];
      };
      const allOrderIds = planBody.workOrders.map((wo) => wo.orderId);
      expect(allOrderIds.some((id) => id.includes("wo-lock-ext-"))).toBe(true);

      // Update .gitignored SARIF and confirm MCP does NOT serve stale readCache
      fs.writeFileSync(sarifPath, makeSarif(true), "utf8");
      const assess2 = parseMcpJson(
        await client.callTool({
          name: "assess_architecture",
          arguments: { workspacePath: repoDir, sarifPaths: ["reports/findings.sarif"] },
        }),
      );
      const assessment2 = assess2["assessment"] as {
        readonly externalFindingsSummary?: { readonly totalFindings: number };
      };
      const ext2 = assessment2.externalFindingsSummary?.totalFindings ?? 0;
      const ext1 = assessment1.externalFindingsSummary?.totalFindings ?? 0;
      expect(ext2).toBeGreaterThan(ext1);
    } finally {
      await client.close();
      await mcp.server.close();
      app.dispose();
    }
  });

  it("Scenario 2: unified external_checks net-new delta, metric improvement, 0-byte rollback, unauthorized .cjs 0-spawn, and graceful missing-tool degradation", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m27-s2-"));
    tempDirs.push(outer);
    const repoDir = path.join(outer, "repo");
    const managedTempRoot = path.join(outer, "sandbox");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "tests"), { recursive: true });
    fs.mkdirSync(managedTempRoot, { recursive: true });

    const initialService = [
      "// COMPLEXITY_SCORE:18",
      "// LEGACY_LINT_DEBT",
      "export function compute(v: number): number {",
      "  return v * 2;",
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(
      path.join(repoDir, "package.json"),
      JSON.stringify({ name: "m27-s2", version: "1.0.0", type: "module", scripts: { test: "node --test tests/*.test.ts" } }, null, 2),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repoDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, allowImportingTsExtensions: true, verbatimModuleSyntax: true },
        include: ["src/**/*.ts"],
      }, null, 2),
      "utf8",
    );
    fs.writeFileSync(path.join(repoDir, "src", "service.ts"), initialService, "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "index.ts"), 'export { compute } from "./service.ts";\n', "utf8");
    fs.writeFileSync(path.join(repoDir, ".dependency-cruiser.cjs"), "module.exports = { forbidden: [] };\n", "utf8");
    fs.writeFileSync(
      path.join(repoDir, "tests", "smoke.test.ts"),
      'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { compute } from "../src/service.ts";\ntest("compute", () => { assert.equal(compute(3), 6); });\n',
      "utf8",
    );
    runGit(repoDir, ["init", "-b", "main"]);
    runGit(repoDir, ["config", "user.name", "M27 E2E"]);
    runGit(repoDir, ["config", "user.email", "m27@fasc.local"]);
    runGit(repoDir, ["config", "commit.gpgsign", "false"]);
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "chore: initial"]);

    const depcruiseRunSpy = vi.fn();
    const fakeLintProvider: ExternalCheckProviderPort = {
      id: "oxlint",
      category: "lint",
      executionTier: "tier1_exec",
      trustLevel: "static_binary_data_config",
      probe: async () => ({
        toolId: "oxlint",
        available: true,
        version: "0.16.0",
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: "mock oxlint",
      }),
      runCheck: async (input) => {
        const items: ExternalDiagnosticItem[] = [];
        for (const f of input.targetFiles ?? [wp("src/service.ts")]) {
          const abs = path.join(input.workspaceRootAbs, f);
          if (!fs.existsSync(abs)) continue;
          const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
          lines.forEach((line, idx) => {
            if (line.includes("LEGACY_LINT_DEBT")) {
              items.push({ tool: "oxlint", category: "lint", ruleId: "no-legacy-debt", severity: "warning", file: f, line: idx + 1, message: "Legacy lint warning" });
            }
            const m = line.match(/COMPLEXITY_SCORE:(\d+)/);
            if (m !== null) {
              items.push({ tool: "oxlint", category: "lint", ruleId: "complexity", severity: "warning", file: f, line: idx + 1, message: `Function has a complexity of ${m[1]} (maximum allowed is 10).` });
            }
            if (line.includes("NEW_LINT_BUG")) {
              items.push({ tool: "oxlint", category: "lint", ruleId: "no-new-bug", severity: "error", file: f, line: idx + 1, message: "Forbidden new lint violation" });
            }
          });
        }
        return ok({
          tool: "oxlint",
          toolVersion: "0.16.0",
          category: "lint",
          trustLevel: "static_binary_data_config",
          durationMs: 2,
          truncated: false,
          diagnostics: items,
          summary: { total: items.length, errorCount: items.filter((d) => d.severity === "error").length, warningCount: items.filter((d) => d.severity === "warning").length, infoCount: 0 },
          limitations: [],
        });
      },
    };
    const fakeDepcruiseProvider: ExternalCheckProviderPort = {
      id: "depcruise",
      category: "architecture_rule",
      executionTier: "tier1_exec",
      trustLevel: "executable_repo_config",
      probe: async () => ({
        toolId: "depcruise",
        available: true,
        version: "17.0.0",
        trustLevel: "executable_repo_config",
        requiresExecutableConfigAuth: true,
        detectedConfigPath: wp(".dependency-cruiser.cjs"),
        detail: "executable .dependency-cruiser.cjs detected",
      }),
      runCheck: async () => {
        depcruiseRunSpy();
        return ok({
          tool: "depcruise",
          toolVersion: "17.0.0",
          category: "architecture_rule",
          trustLevel: "executable_repo_config",
          durationMs: 2,
          truncated: false,
          diagnostics: [],
          summary: { total: 0, errorCount: 0, warningCount: 0, infoCount: 0 },
          limitations: [],
        });
      },
    };

    const runPatch = async (
      newContent: string,
      providers: readonly ExternalCheckProviderPort[],
    ) => {
      const regRes = createLanguageRegistry([createTypeScriptLanguageAdapter()]);
      if (!regRes.ok) throw new Error(regRes.error.message);
      const sandboxManager = createSandboxManager({ managedTempRoot });
      const evidenceStore = createInMemoryEvidenceStore();
      const ports = createWorkflowPorts({ registry: regRes.value, sandboxManager, evidenceStore });
      const serviceAbs = path.join(repoDir, "src", "service.ts");
      const current = fs.readFileSync(serviceAbs, "utf8");
      return executeSafeRefactorStep(
        { ...ports.safeRefactorPorts, getExternalCheckProviders: () => providers },
        {
          targetPath: repoDir,
          transform: {
            kind: "verifiedPatch",
            mode: "refactor",
            intent: "general_refactor",
            operations: [
              {
                kind: "replace_full",
                path: wp("src/service.ts"),
                expectedBeforeFingerprint: computeContentFingerprint(current),
                content: newContent,
              },
            ],
          },
          commitMessage: "refactor: m27 scenario 2",
          executionAuthorization: {
            granted: true,
            scope: "project_test_execution",
            grantedBy: "m27-e2e",
          },
        },
      );
    };

    // 2a. Line shift (+20 lines) + complexity 18 -> 16: 0 net-new, unauthorized .cjs has 0 spawn + top-level limitations
    const shiftedImproved = [
      ...Array.from({ length: 20 }, (_, i) => `// shift line ${String(i + 1)}`),
      "// COMPLEXITY_SCORE:16",
      "// LEGACY_LINT_DEBT",
      "export function compute(v: number): number {",
      "  return v * 2;",
      "}",
      "",
    ].join("\n");
    const r1 = await runPatch(shiftedImproved, [fakeLintProvider, fakeDepcruiseProvider]);
    expect(r1.status).toBe("committed");
    if (r1.status === "committed") {
      expect(depcruiseRunSpy).toHaveBeenCalledTimes(0);
      expect(r1.gateReport.limitations.some((l) => l.includes("depcruise"))).toBe(true);
    }

    // 2b. Sneak in 1 net-new lint violation -> blocked & 0-byte rollback
    const preSha = runGit(repoDir, ["rev-parse", "HEAD"]);
    const preSnap = snapshotRepoFiles(repoDir);
    const withNewBug = shiftedImproved.replace("return v * 2;", "// NEW_LINT_BUG\n  return v * 2;");
    const r2 = await runPatch(withNewBug, [fakeLintProvider]);
    expect(r2.status).toBe("rolled_back");
    if (r2.status === "rolled_back") {
      const extGate = r2.gateReport?.gates.find((g) => g.gateId === "external_checks");
      expect(extGate?.status).toBe("failed");
    }
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(preSha);
    expect(snapshotRepoFiles(repoDir)).toEqual(preSnap);

    // 2c. Unplug all external tools -> TOOL_NOT_AVAILABLE graceful skip & commit
    const unavailableProvider: ExternalCheckProviderPort = {
      id: "oxlint",
      category: "lint",
      executionTier: "tier1_exec",
      trustLevel: "static_binary_data_config",
      probe: async () => ({
        toolId: "oxlint",
        available: false,
        version: null,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: "not installed",
      }),
      runCheck: async () => err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: "typescript" as never, message: "missing" }),
    };
    const cleanTweak = shiftedImproved.replace("return v * 2;", "const doubled = v * 2;\n  return doubled;");
    const r3 = await runPatch(cleanTweak, [unavailableProvider]);
    expect(r3.status).toBe("committed");
    if (r3.status === "committed") {
      const extGate = r3.gateReport.gates.find((g) => g.gateId === "external_checks");
      expect(extGate?.status).toBe("skipped");
      expect(extGate?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
    }
  }, 60_000);

  it("Scenario 3: Opt-in dead code produces 0 subprocesses by default, dead_code_bloat on opt-in, and honest limitations for missing tools", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m27-s3-"));
    tempDirs.push(outer);
    const repoDir = path.join(outer, "repo");
    const stateDir = path.join(outer, "state");
    fs.mkdirSync(path.join(repoDir, "web", "src"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "svc"), { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "web", "package.json"), JSON.stringify({ name: "web", version: "1.0.0" }), "utf8");
    fs.writeFileSync(
      path.join(repoDir, "web", "tsconfig.json"),
      JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true }, include: ["src/**/*.ts"] }),
      "utf8",
    );
    fs.writeFileSync(path.join(repoDir, "web", "src", "index.ts"), "export function live(): number { return 1; }\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "web", "src", "unused.ts"), "export function deadFn(): number { return 0; }\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "svc", "go.mod"), "module example.com/svc\n\ngo 1.22\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "svc", "main.go"), "package main\nfunc main() {}\n", "utf8");
    runGit(repoDir, ["init", "-b", "main"]);
    runGit(repoDir, ["config", "user.name", "M27 E2E"]);
    runGit(repoDir, ["config", "user.email", "m27@fasc.local"]);
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "chore: initial"]);

    const tsRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("5.42.1"));
      return ok(procOk(JSON.stringify({ files: ["src/unused.ts"], issues: [] })));
    });
    const goRunner = vi.fn<GoProcessRunner>(async () =>
      err({ code: "SPAWN_FAILED", message: "ENOENT", systemCode: "ENOENT" }),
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
      const defaultRes = await app.assessArchitecture({ targetPath: repoDir });
      expect(defaultRes.ok).toBe(true);
      expect(tsRunner).toHaveBeenCalledTimes(0);
      expect(goRunner).toHaveBeenCalledTimes(0);
      if (defaultRes.ok) {
        expect(defaultRes.value.assessment.findings.some((f) => f.category === "dead_code_bloat")).toBe(false);
      }

      const optInRes = await app.assessArchitecture({ targetPath: repoDir, includeDeadCode: true });
      expect(optInRes.ok).toBe(true);
      if (optInRes.ok) {
        expect(optInRes.value.assessment.findings.some((f) => f.category === "dead_code_bloat")).toBe(true);
        expect(optInRes.value.limitations.some((l) => l.includes("TOOL_NOT_AVAILABLE"))).toBe(true);
      }
    } finally {
      app.dispose();
    }
  });

  it.skipIf(INSTALLED_REAL_TOOLS.length === 0)(
    "Scenario 4: Conditional real external tool read-only zero-cache smoke check",
    async () => {
      const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m27-s4-"));
      tempDirs.push(outer);
      const repoDir = path.join(outer, "repo");
      fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
      fs.writeFileSync(path.join(repoDir, "src", "sample.ts"), "export const answer = 42;\n", "utf8");
      const before = snapshotRepoFiles(repoDir);
      const targetTool = INSTALLED_REAL_TOOLS[0]!;
      expect(targetTool.version.length).toBeGreaterThan(0);
      if (targetTool.tool === "oxlint") {
        execFileSync("oxlint", ["--format", "json", "src/sample.ts"], { cwd: repoDir, encoding: "utf8" });
      } else if (targetTool.tool === "ruff") {
        fs.writeFileSync(path.join(repoDir, "src", "sample.py"), "VALUE = 42\n", "utf8");
        execFileSync("ruff", ["check", "--output-format", "json", "--no-fix", "--no-cache", "src/sample.py"], { cwd: repoDir, encoding: "utf8" });
      } else {
        fs.writeFileSync(path.join(repoDir, "go.mod"), "module example.com/smoke\n\ngo 1.22\n", "utf8");
        fs.writeFileSync(path.join(repoDir, "main.go"), "package main\nfunc main() {}\n", "utf8");
        execFileSync("golangci-lint", ["run", "--output.json.path", "stdout"], {
          cwd: repoDir,
          encoding: "utf8",
          env: { ...process.env, GOLANGCI_LINT_CACHE: path.join(outer, "gl-cache") },
        });
      }
      if (targetTool.tool === "oxlint") {
        expect(snapshotRepoFiles(repoDir)).toEqual(before);
      }
    },
  );
});
