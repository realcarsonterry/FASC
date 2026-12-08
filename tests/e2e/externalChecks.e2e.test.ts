import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkflowPorts } from "../../src/composition/createWorkflowPorts.js";
import type {
  ExternalCheckProviderPort,
  ExternalDiagnosticItem,
} from "../../src/languages/contracts/public.js";
import { createLanguageRegistry } from "../../src/languages/registry/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import { createSandboxManager } from "../../src/modules/sandbox/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import { ok } from "../../src/shared/result.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../src/shared/workspacePath.js";
import { createInMemoryEvidenceStore } from "../../src/workflows/evidence/index.js";
import { executeSafeRefactorStep } from "../../src/workflows/execute-safe-step/index.js";

const tempDirs: string[] = [];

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

function createTempTsGitRepo(files: Readonly<Record<string, string>>) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m25-ext-e2e-"));
  tempDirs.push(outer);
  const repoDir = path.join(outer, "repo");
  const managedTempRoot = path.join(outer, "sandbox");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const allFiles: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "m25-ext-fixture",
        version: "1.0.0",
        type: "module",
        scripts: { test: "node --test tests/*.test.ts" },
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
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "src/index.ts": 'export { greet } from "./service.ts";\n',
    "tests/smoke.test.ts": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { greet } from "../src/service.ts";',
      'test("greet works", () => { assert.equal(greet("ok"), "hi:ok"); });',
      "",
    ].join("\n"),
    ...files,
  };

  for (const [rel, content] of Object.entries(allFiles)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "M25 Test"]);
  runGit(repoDir, ["config", "user.email", "m25@example.com"]);
  runGit(repoDir, ["config", "commit.gpgsign", "false"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial"]);
  return { repoDir, managedTempRoot, baseSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
}

function createFakeScannerProvider(params: {
  readonly id: string;
  readonly category: "lint" | "architecture_rule";
  readonly requiresAuth?: boolean;
  readonly scanContent: (content: string, file: WorkspacePath) => ExternalDiagnosticItem[];
  readonly onRun?: () => void;
}): ExternalCheckProviderPort {
  const trustLevel =
    params.requiresAuth === true ? "executable_repo_config" : "static_binary_data_config";
  return {
    id: params.id,
    category: params.category,
    executionTier: "tier1_exec",
    trustLevel,
    async probe() {
      return {
        toolId: params.id,
        available: true,
        version: "1.0.0",
        trustLevel,
        requiresExecutableConfigAuth: params.requiresAuth === true,
        detail: `${params.id} fake scanner ready`,
      };
    },
    async runCheck(input) {
      params.onRun?.();
      const targetFiles = input.targetFiles ?? [wp("src/service.ts")];
      const diagnostics: ExternalDiagnosticItem[] = [];
      for (const rel of targetFiles) {
        const abs = path.join(input.workspaceRootAbs, rel);
        if (!fs.existsSync(abs)) continue;
        diagnostics.push(...params.scanContent(fs.readFileSync(abs, "utf8"), rel));
      }
      return ok({
        tool: params.id,
        toolVersion: "1.0.0",
        category: params.category,
        trustLevel,
        durationMs: 2,
        truncated: false,
        diagnostics,
        summary: {
          total: diagnostics.length,
          errorCount: diagnostics.filter((d) => d.severity === "error").length,
          warningCount: diagnostics.filter((d) => d.severity === "warning").length,
          infoCount: 0,
        },
        limitations: [],
      });
    },
  };
}

function buildWiredSafePorts(
  managedTempRoot: string,
  externalProviders: readonly ExternalCheckProviderPort[],
) {
  const regResult = createLanguageRegistry([createTypeScriptLanguageAdapter()]);
  if (!regResult.ok) throw new Error(regResult.error.message);
  const sandboxManager = createSandboxManager({ managedTempRoot });
  const evidenceStore = createInMemoryEvidenceStore();
  const wired = createWorkflowPorts({ registry: regResult.value, sandboxManager, evidenceStore });
  return {
    ...wired.safeRefactorPorts,
    getExternalCheckProviders: () => externalProviders,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M25 E2E: unified external_checks gate in real temporary Git repository", () => {
  it("commits when pre-existing lint debt only shifts +30 lines, and rolls back 0 bytes when a net-new lint violation is snuck in", async () => {
    const initialSource = [
      "// legacy marker: console.log is pre-existing debt",
      'const legacy = "console.warn";',
      "export function greet(name: string): string {",
      "  void legacy;",
      '  return `hi:${name}`;',
      "}",
      "",
    ].join("\n");
    const { repoDir, managedTempRoot } = createTempTsGitRepo({ "src/service.ts": initialSource });

    const lintScanner = createFakeScannerProvider({
      id: "oxlint",
      category: "lint",
      scanContent(content, file) {
        const items: ExternalDiagnosticItem[] = [];
        const lines = content.split(/\r?\n/);
        lines.forEach((lineText, idx) => {
          if (lineText.includes("console.")) {
            items.push({
              tool: "oxlint",
              category: "lint",
              ruleId: "no-console",
              severity: "warning",
              file,
              line: idx + 1,
              message: "Unexpected console usage.",
            });
          }
        });
        return items;
      },
    });

    const ports = buildWiredSafePorts(managedTempRoot, [lintScanner]);
    const padding = Array.from({ length: 30 }, (_, i) => `// padding line ${String(i + 1)}`).join("\n");
    const shiftedSource = `${padding}\n${initialSource}`;

    // 1) Shift pre-existing debt down by 30 lines -> MUST commit!
    const shiftedOutcome = await executeSafeRefactorStep(ports, {
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: wp("src/service.ts"),
            expectedBeforeFingerprint: computeContentFingerprint(initialSource),
            content: shiftedSource,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "m25-e2e",
      },
    });
    expect(shiftedOutcome.status).toBe("committed");
    if (shiftedOutcome.status === "committed") {
      const extGate = shiftedOutcome.gateReport.gates.find((g) => g.gateId === "external_checks");
      expect(extGate?.status).toBe("passed");
    }

    // 2) Sneak in 1 net-new console.error violation -> MUST block and rollback with 0-byte diff!
    const beforeRollbackBytes = snapshotRepoFiles(repoDir);
    const shaBefore = runGit(repoDir, ["rev-parse", "HEAD"]);
    const badSource = `${shiftedSource}\n// snuck violation: console.error("oops")\n`;

    const blockedOutcome = await executeSafeRefactorStep(ports, {
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: wp("src/service.ts"),
            expectedBeforeFingerprint: computeContentFingerprint(shiftedSource),
            content: badSource,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "m25-e2e",
      },
    });

    expect(blockedOutcome.status).toBe("rolled_back");
    if (blockedOutcome.status === "rolled_back") {
      expect(blockedOutcome.gateReport?.decision).toBe("blocked");
      const extGate = blockedOutcome.gateReport?.gates.find((g) => g.gateId === "external_checks");
      expect(extGate?.status).toBe("failed");
      expect(extGate?.reasonCode).toBe("NEW_EXTERNAL_CHECK_VIOLATIONS");
      expect(blockedOutcome.gateReport?.actionableFeedback.some((f) => f.message.includes("no-console"))).toBe(true);
    }
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(shaBefore);
    expect(snapshotRepoFiles(repoDir)).toEqual(beforeRollbackBytes);
  }, 30_000);

  it("skips unauthorized executable config with 0 invocations & propagates limitation, then blocks when explicitly authorized", async () => {
    const initialSource = [
      "export function greet(name: string): string {",
      '  return `hi:${name}`;',
      "}",
      "",
    ].join("\n");
    const { repoDir, managedTempRoot } = createTempTsGitRepo({ "src/service.ts": initialSource });

    const runSpy = vi.fn();
    const depcruiseFake = createFakeScannerProvider({
      id: "depcruise",
      category: "architecture_rule",
      requiresAuth: true,
      onRun: runSpy,
      scanContent(content, file) {
        if (!content.includes("FORBIDDEN_LAYER_IMPORT")) return [];
        return [
          {
            tool: "depcruise",
            category: "architecture_rule",
            ruleId: "no-cross-layer",
            severity: "error",
            file,
            line: 1,
            message: "Cross-layer import forbidden",
            fingerprintSeed: "no-cross-layer|src/service.ts->src/infra.ts",
          },
        ];
      },
    });

    const ports = buildWiredSafePorts(managedTempRoot, [depcruiseFake]);
    const violatingContent = `// FORBIDDEN_LAYER_IMPORT\n${initialSource}`;

    // Without executable_config_execution auth: 0 runs, honest limitation, commits cleanly
    const unauthOutcome = await executeSafeRefactorStep(ports, {
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: wp("src/service.ts"),
            expectedBeforeFingerprint: computeContentFingerprint(initialSource),
            content: violatingContent,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "m25-e2e",
      },
    });
    expect(runSpy).toHaveBeenCalledTimes(0);
    expect(unauthOutcome.status).toBe("committed");
    if (unauthOutcome.status === "committed") {
      expect(
        unauthOutcome.limitations.some((l) => l.includes("EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED")),
      ).toBe(true);
    }

    // With explicit executable_config_execution auth: runs and blocks a new violation!
    const secondViolating = `// FORBIDDEN_LAYER_IMPORT\n// second\n${initialSource}`;
    const cleanSource = `${initialSource}// clean\n`;
    const authRepo = createTempTsGitRepo({ "src/service.ts": cleanSource });
    const authPorts = buildWiredSafePorts(authRepo.managedTempRoot, [depcruiseFake]);
    const authOutcome = await executeSafeRefactorStep(authPorts, {
      targetPath: authRepo.repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: wp("src/service.ts"),
            expectedBeforeFingerprint: computeContentFingerprint(cleanSource),
            content: secondViolating,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_and_executable_config",
        grantedBy: "m25-e2e",
        allowedExecutableConfigTools: ["depcruise"],
      },
    });
    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(authOutcome.status).toBe("rolled_back");
    if (authOutcome.status === "rolled_back") {
      const extGate = authOutcome.gateReport?.gates.find((g) => g.gateId === "external_checks");
      expect(extGate?.status).toBe("failed");
      expect(extGate?.reasonCode).toBe("NEW_EXTERNAL_CHECK_VIOLATIONS");
    }
  }, 30_000);

  it("degrades gracefully in 0ms when no external checker binaries are available", async () => {
    const initialSource = 'export function greet(name: string): string { return `hi:${name}`; }\n';
    const { repoDir, managedTempRoot } = createTempTsGitRepo({ "src/service.ts": initialSource });
    const runSpy = vi.fn();
    const unavailableProvider: ExternalCheckProviderPort = {
      id: "missing_tool",
      category: "lint",
      executionTier: "tier1_exec",
      trustLevel: "static_binary_data_config",
      async probe() {
        return {
          toolId: "missing_tool",
          available: false,
          version: null,
          trustLevel: "static_binary_data_config",
          requiresExecutableConfigAuth: false,
          detail: "missing_tool not on PATH",
        };
      },
      async runCheck() {
        runSpy();
        throw new Error("Should never be invoked on zero-tool fast path");
      },
    };

    const ports = buildWiredSafePorts(managedTempRoot, [unavailableProvider]);
    const updatedSource = 'export function greet(name: string): string { return `hi:${name.trim()}`; }\n';
    const outcome = await executeSafeRefactorStep(ports, {
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: wp("src/service.ts"),
            expectedBeforeFingerprint: computeContentFingerprint(initialSource),
            content: updatedSource,
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "m25-e2e",
      },
    });

    expect(runSpy).toHaveBeenCalledTimes(0);
    expect(outcome.status).toBe("committed");
    if (outcome.status === "committed") {
      const extGate = outcome.gateReport.gates.find((g) => g.gateId === "external_checks");
      expect(extGate?.status).toBe("skipped");
      expect(extGate?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
    }
  }, 30_000);
});
