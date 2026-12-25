import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatSafeRefactorOutcomeText } from "../../src/adapters/cli/refactorFormatter.js";
import { buildManagedLanguageRegistry } from "../../src/composition/createLanguageAdapters.js";
import { createWorkflowPorts } from "../../src/composition/createWorkflowPorts.js";
import type { TsExternalProcessRunner } from "../../src/languages/typescript/public.js";
import { createSandboxManager } from "../../src/modules/sandbox/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import type { ProcessExecutionOutput } from "../../src/platform/process/types.js";
import { err, ok } from "../../src/shared/result.js";
import type { LanguageId } from "../../src/shared/languageId.js";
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
    durationMs: 3,
    ...overrides,
  };
}

function createTempEslintGitRepo(files: Readonly<Record<string, string>>) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-d16-eslint-e2e-"));
  tempDirs.push(outer);
  const repoDir = path.join(outer, "repo");
  const managedTempRoot = path.join(outer, "sandbox");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const allFiles: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "d16-eslint-fixture",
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
    "eslint.config.mjs": 'export default [{ rules: { "no-console": "error" } }];\n',
    "src/index.ts": 'export { formatLabel } from "./service.ts";\n',
    "tests/smoke.test.ts": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { formatLabel } from "../src/service.ts";',
      'test("formatLabel works", () => { assert.equal(formatLabel("ok"), "label:ok"); });',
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
  runGit(repoDir, ["config", "user.name", "D16 Test"]);
  runGit(repoDir, ["config", "user.email", "d16@example.com"]);
  runGit(repoDir, ["config", "commit.gpgsign", "false"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial eslint fixture"]);
  return { repoDir, managedTempRoot, baseSha: runGit(repoDir, ["rev-parse", "HEAD"]) };
}

/**
 * Controlled mock ESLint CLI runner: reads real files from `req.cwd` (baseline repo or candidate
 * worktree), honors `eslint.config.mjs` rules, and emits official ESLint `--format json` payloads.
 */
function createMockEslintRunner(options?: {
  readonly failCandidateMode?: "truncate" | "exit2";
  readonly repoRootAbs?: string;
}) {
  const spy = vi.fn<TsExternalProcessRunner>(async (req) => {
    if (req.command !== "eslint") {
      return err({ code: "SPAWN_FAILED", message: `tool '${req.command}' not installed` });
    }
    if (req.args.includes("--version")) {
      return ok(procOk("v9.20.0\n"));
    }
    const cwd = req.cwd ?? "";
    const isCandidateWorktree =
      options?.repoRootAbs !== undefined && path.resolve(cwd) !== path.resolve(options.repoRootAbs);
    if (isCandidateWorktree && options?.failCandidateMode === "truncate") {
      return ok(procOk('[{"filePath":"src/service.ts"', { outputTruncated: true, stdoutTruncated: true }));
    }
    if (isCandidateWorktree && options?.failCandidateMode === "exit2") {
      return ok(procOk("", { exitCode: 2, stderr: `ESLint fatal config error in ${cwd}` }));
    }

    const configText = fs.existsSync(path.join(cwd, "eslint.config.mjs"))
      ? fs.readFileSync(path.join(cwd, "eslint.config.mjs"), "utf8")
      : "";
    const noConsoleEnabled = !configText.includes('"no-console": "off"');
    const relTargets = req.args.filter((arg) => !arg.startsWith("-") && arg !== "json");
    const results = relTargets.map((rel) => {
      const abs = path.resolve(cwd, rel);
      const messages: Array<Record<string, unknown>> = [];
      if (fs.existsSync(abs) && noConsoleEnabled) {
        const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
        lines.forEach((lineText, idx) => {
          if (lineText.includes("console.")) {
            messages.push({
              ruleId: "no-console",
              severity: 2,
              message: "Unexpected console statement.",
              line: idx + 1,
              column: 3,
            });
          }
        });
      }
      return { filePath: abs, messages };
    });
    const hasErrors = results.some((r) => r.messages.length > 0);
    return ok(procOk(JSON.stringify(results), { exitCode: hasErrors ? 1 : 0 }));
  });
  return spy;
}

function buildWiredPorts(managedTempRoot: string, runner: TsExternalProcessRunner, preferredTool?: "eslint" | "auto") {
  const managed = buildManagedLanguageRegistry({
    typescript: {
      externalLint: {
        processRunner: runner,
        ...(preferredTool !== undefined ? { preferredTool } : {}),
      },
    },
  });
  const sandboxManager = createSandboxManager({ managedTempRoot });
  const evidenceStore = createInMemoryEvidenceStore();
  const wired = createWorkflowPorts({
    registry: managed.registry,
    sandboxManager,
    evidenceStore,
  });
  return {
    managed,
    safeRefactorPorts: {
      ...wired.safeRefactorPorts,
      getExternalCheckProviders: (lang: LanguageId) =>
        (managed.registry.getAdapter(lang)?.tier1Extensions?.externalChecks ?? []).filter(
          (provider) => provider.id === "ts_lint",
        ),
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("D-16 E2E: ESLint integration via tsExternalLintCheck & external_checks gate", () => {
  it("keeps pre-existing ESLint debt passing (+20 line shift), blocks net-new ESLint issue with 0-byte rollback, and leaves no .eslintcache", async () => {
    const initialSource = [
      "// pre-existing lint debt: console.warn('legacy')",
      "export function formatLabel(name: string): string {",
      '  return `label:${name}`;',
      "}",
      "",
    ].join("\n");
    const { repoDir, managedTempRoot } = createTempEslintGitRepo({ "src/service.ts": initialSource });
    const runner = createMockEslintRunner({ repoRootAbs: repoDir });
    const { managed, safeRefactorPorts } = buildWiredPorts(managedTempRoot, runner, "eslint");

    try {
      const padding = Array.from({ length: 20 }, (_, i) => `// shift line ${String(i + 1)}`).join("\n");
      const shiftedSource = `${padding}\n${initialSource}`;

      // 1) Pre-existing ESLint issue shifted -> MUST pass & commit
      const commitOutcome = await executeSafeRefactorStep(safeRefactorPorts, {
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
          scope: "project_test_and_executable_config",
          grantedBy: "d16-e2e",
          allowedExecutableConfigTools: ["eslint"],
        },
      });
      expect(commitOutcome.status).toBe("committed");
      if (commitOutcome.status === "committed") {
        const extGate = commitOutcome.gateReport.gates.find((g) => g.gateId === "external_checks");
        expect(extGate?.status).toBe("passed");
        expect(extGate?.details.kind).toBe("external_checks");
        if (extGate?.details.kind === "external_checks") {
          expect(extGate.details.totalBaselineCount).toBe(1);
          expect(extGate.details.totalCandidateCount).toBe(1);
          expect(extGate.details.netNewCount).toBe(0);
          expect(extGate.details.tools.map((t) => t.tool)).toEqual(["eslint"]);
        }
      }
      expect(fs.existsSync(path.join(repoDir, ".eslintcache"))).toBe(false);

      // 2) Candidate introduces 1 net-new ESLint issue -> MUST block & rollback 0 bytes
      const beforeBytes = snapshotRepoFiles(repoDir);
      const beforeSha = runGit(repoDir, ["rev-parse", "HEAD"]);
      const badSource = `${shiftedSource}\n// newly introduced console.error('bad')\n`;

      const rollbackOutcome = await executeSafeRefactorStep(safeRefactorPorts, {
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
          scope: "project_test_and_executable_config",
          grantedBy: "d16-e2e",
          allowedExecutableConfigTools: ["eslint"],
        },
      });
      expect(rollbackOutcome.status).toBe("rolled_back");
      if (rollbackOutcome.status === "rolled_back") {
        const extGate = rollbackOutcome.gateReport?.gates.find((g) => g.gateId === "external_checks");
        expect(extGate?.status).toBe("failed");
        expect(extGate?.reasonCode).toBe("NEW_EXTERNAL_CHECK_VIOLATIONS");
        expect(
          rollbackOutcome.gateReport?.actionableFeedback.some(
            (f) => f.code === "eslint:no-console" && f.message.includes("src/service.ts:"),
          ),
        ).toBe(true);
      }
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(beforeSha);
      expect(snapshotRepoFiles(repoDir)).toEqual(beforeBytes);
    } finally {
      await managed.dispose();
    }
  }, 30_000);

  it("enforces 0 ESLint spawns when only project_test_execution is granted and surfaces auth limitation to top-level & CLI", async () => {
    const initialSource = 'export function formatLabel(name: string): string { return `label:${name}`; }\n';
    const { repoDir, managedTempRoot } = createTempEslintGitRepo({ "src/service.ts": initialSource });
    const runner = createMockEslintRunner({ repoRootAbs: repoDir });
    const { managed, safeRefactorPorts } = buildWiredPorts(managedTempRoot, runner, "eslint");

    try {
      const updatedSource = `// console.log("would violate if authorized")\n${initialSource}`;
      const outcome = await executeSafeRefactorStep(safeRefactorPorts, {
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
          grantedBy: "d16-e2e-unauth",
        },
      });

      // Strict 0 spawns across BOTH probe and runCheck!
      expect(runner).toHaveBeenCalledTimes(0);
      expect(outcome.status).toBe("committed");
      if (outcome.status === "committed") {
        const extGate = outcome.gateReport.gates.find((g) => g.gateId === "external_checks");
        expect(extGate?.status).toBe("skipped");
        expect(extGate?.reasonCode).toBe("EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED");
        expect(
          outcome.limitations.some(
            (l) => l.includes("EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED") && l.includes("eslint"),
          ),
        ).toBe(true);
        const cliText = formatSafeRefactorOutcomeText(outcome);
        expect(cliText).toContain("EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED");
        expect(cliText).toContain("eslint");
      }
    } finally {
      await managed.dispose();
    }
  }, 30_000);

  it("fails closed (inconclusive + top-level limitations, never 0-issue pass) on ESLint config drift and truncated/exit-2 candidate output", async () => {
    const initialSource = [
      "// console.warn('existing')",
      'export function formatLabel(name: string): string { return `label:${name}`; }',
      "",
    ].join("\n");
    const { repoDir, managedTempRoot } = createTempEslintGitRepo({ "src/service.ts": initialSource });
    const initialConfig = fs.readFileSync(path.join(repoDir, "eslint.config.mjs"), "utf8");

    // 1) Config drift: candidate weakens eslint.config.mjs to silence errors -> MUST NOT pass!
    const driftRunner = createMockEslintRunner({ repoRootAbs: repoDir });
    const driftWired = buildWiredPorts(managedTempRoot, driftRunner, "eslint");
    try {
      const driftOutcome = await executeSafeRefactorStep(driftWired.safeRefactorPorts, {
        targetPath: repoDir,
        projectId: "typescript:.",
        verificationPolicy: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
          gates: {
            ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
            external_checks: { enabled: true, required: true },
          },
        },
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: wp("eslint.config.mjs"),
              expectedBeforeFingerprint: computeContentFingerprint(initialConfig),
              content: 'export default [{ rules: { "no-console": "off" } }];\n',
            },
          ],
        },
        executionAuthorization: {
          granted: true,
          scope: "project_test_and_executable_config",
          grantedBy: "d16-e2e-drift",
          allowedExecutableConfigTools: ["eslint"],
        },
      });
      expect(driftOutcome.status).toBe("rolled_back");
      if (driftOutcome.status === "rolled_back") {
        const extGate = driftOutcome.gateReport?.gates.find((g) => g.gateId === "external_checks");
        expect(extGate?.status).toBe("inconclusive");
        expect(extGate?.reasonCode).toBe("TOOLCHAIN_INCOMPARABLE");
        expect(driftOutcome.limitations.some((l) => l.includes("eslint") && l.includes("drifted"))).toBe(true);
      }
    } finally {
      await driftWired.managed.dispose();
    }

    // 2) Candidate JSON truncation -> inconclusive(EXTERNAL_CHECK_FAILED), rolls back when required, propagates limitation
    const truncRunner = createMockEslintRunner({ repoRootAbs: repoDir, failCandidateMode: "truncate" });
    const truncWired = buildWiredPorts(managedTempRoot, truncRunner, "eslint");
    try {
      const truncOutcome = await executeSafeRefactorStep(truncWired.safeRefactorPorts, {
        targetPath: repoDir,
        verificationPolicy: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
          gates: {
            ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
            external_checks: { enabled: true, required: true },
          },
        },
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: wp("src/service.ts"),
              expectedBeforeFingerprint: computeContentFingerprint(initialSource),
              content: `// benign edit\n${initialSource}`,
            },
          ],
        },
        executionAuthorization: {
          granted: true,
          scope: "project_test_and_executable_config",
          grantedBy: "d16-e2e-trunc",
          allowedExecutableConfigTools: ["eslint"],
        },
      });
      expect(truncOutcome.status).toBe("rolled_back");
      if (truncOutcome.status === "rolled_back") {
        const extGate = truncOutcome.gateReport?.gates.find((g) => g.gateId === "external_checks");
        expect(extGate?.status).toBe("inconclusive");
        expect(extGate?.reasonCode).toBe("EXTERNAL_CHECK_FAILED");
        expect(truncOutcome.limitations.some((l) => l.includes("eslint") && l.includes("truncated"))).toBe(true);
      }
    } finally {
      await truncWired.managed.dispose();
    }

    // 3) Candidate exit code 2 -> inconclusive(EXTERNAL_CHECK_FAILED), redacted & propagated to CLI
    const exit2Runner = createMockEslintRunner({ repoRootAbs: repoDir, failCandidateMode: "exit2" });
    const exit2Wired = buildWiredPorts(managedTempRoot, exit2Runner, "eslint");
    try {
      const exit2Outcome = await executeSafeRefactorStep(exit2Wired.safeRefactorPorts, {
        targetPath: repoDir,
        verificationPolicy: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
          gates: {
            ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
            external_checks: { enabled: true, required: true },
          },
        },
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: wp("src/service.ts"),
              expectedBeforeFingerprint: computeContentFingerprint(initialSource),
              content: `// benign edit 2\n${initialSource}`,
            },
          ],
        },
        executionAuthorization: {
          granted: true,
          scope: "project_test_and_executable_config",
          grantedBy: "d16-e2e-exit2",
          allowedExecutableConfigTools: ["eslint"],
        },
      });
      expect(exit2Outcome.status).toBe("rolled_back");
      if (exit2Outcome.status === "rolled_back") {
        const extGate = exit2Outcome.gateReport?.gates.find((g) => g.gateId === "external_checks");
        expect(extGate?.status).toBe("inconclusive");
        expect(extGate?.reasonCode).toBe("EXTERNAL_CHECK_FAILED");
        expect(
          exit2Outcome.limitations.some((l) => l.includes("eslint") && l.includes("unexpected code 2")),
        ).toBe(true);
        const cliText = formatSafeRefactorOutcomeText(exit2Outcome);
        expect(cliText).toContain("unexpected code 2");
      }
    } finally {
      await exit2Wired.managed.dispose();
    }
  }, 45_000);
});
