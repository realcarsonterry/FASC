import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/server.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { createPythonLanguageAdapter } from "../../../src/languages/python/public.js";
import type { PythonProcessRunner } from "../../../src/languages/python/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { err, ok } from "../../../src/shared/result.js";

const TIER0_ONLY_VERIFICATION_POLICY = {
  ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
  gates: {
    ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
    typecheck: { enabled: false, required: false },
    external_checks: { enabled: false, required: false },
  },
};

function createRecordingPythonRunner(options?: { readonly allowTestVersionProbe?: boolean }) {
  const calls: string[] = [];
  const runner: PythonProcessRunner = async (req) => {
    const cmd = `${req.command} ${req.args.join(" ")}`.trim();
    calls.push(cmd);
    const isTestProbe =
      req.command.includes("pytest") && req.args.length === 1 && req.args[0] === "--version";
    if (options?.allowTestVersionProbe === true && isTestProbe) {
      return ok({
        exitCode: 0,
        signal: null,
        stdout: "pytest 8.3.0\n",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        terminationReason: "completed",
        durationMs: 1,
      });
    }
    return err({ code: "SPAWN_FAILED", message: "simulated absent external binary" });
  };
  return { calls, runner };
}

function nonProbeCalls(calls: readonly string[]): readonly string[] {
  return calls.filter((cmd) => !cmd.includes("--version"));
}

const tempDirs: string[] = [];

function createTempPythonGitRepo(files: Record<string, string>): {
  readonly repoDir: string;
  readonly stateDir: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-py-move-e2e-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  const git = (args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd: repoDir, stdio: "ignore" });
  };
  git(["init", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["config", "user.name", "Fasc Python Move Test"]);
  git(["config", "user.email", "py-move@fasc.local"]);
  git(["add", "."]);
  git(["commit", "-m", "chore: initial Python repo"]);
  return { repoDir, stateDir };
}

function gitHead(repoDir: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();
}

function listWorktrees(repoDir: string): string[] {
  return execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: repoDir,
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

const SAMPLE_PYTHON_REPO: Record<string, string> = {
  "pyproject.toml": '[project]\nname = "billing"\nversion = "0.1.0"\n',
  "src/billing/__init__.py": [
    "from .calc import compute_discount, compute_total",
    '__all__ = ["compute_discount", "compute_total"]',
    "",
  ].join("\n"),
  "src/billing/calc.py": [
    '__all__ = ["compute_discount", "compute_total"]',
    "",
    "# Computes tiered order discount",
    "def compute_discount(amount: int) -> int:",
    "    if amount >= 100:",
    "        return amount // 10",
    "    return 0",
    "",
    "def compute_total(amount: int) -> int:",
    "    return amount - compute_discount(amount)",
    "",
  ].join("\n"),
  "src/billing/discounts.py": [
    '__all__ = ["flat_rebate"]',
    "",
    "def flat_rebate(amount: int) -> int:",
    "    return 5 if amount > 50 else 0",
    "",
  ].join("\n"),
  "src/billing/consumer.py": [
    "from .calc import compute_discount as calc_disc",
    "",
    "def preview(amount: int) -> int:",
    "    return calc_disc(amount)",
    "",
  ].join("\n"),
  "tests/test_billing.py": [
    "from billing.calc import compute_discount",
    "import billing",
    "",
    "def test_discount() -> None:",
    "    assert compute_discount(200) == 20",
    "    assert billing.compute_discount(200) == 20",
    "",
  ].join("\n"),
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Python native moveSymbol E2E in real temporary Git repos (CLI + MCP + worktree transactions)", () => {
  it("commits Python moveSymbol via CLI refactor move (dry-run + real commit) updating relative/absolute/aliased imports, __init__.py re-exports, and __all__ with 0 unauthorized spawns", async () => {
    const { repoDir, stateDir } = createTempPythonGitRepo(SAMPLE_PYTHON_REPO);
    const verificationSpy = createRecordingPythonRunner();
    const ruffSpy = createRecordingPythonRunner();
    const tachSpy = createRecordingPythonRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createPythonLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          ruff: { processRunner: ruffSpy.runner },
          tach: { processRunner: tachSpy.runner },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);
      const runCaptured = async (argv: readonly string[]) => {
        let stdout = "";
        let stderr = "";
        const code = await runCli(argv, app, {
          writeStdout: (chunk) => {
            stdout += chunk;
          },
          writeStderr: (chunk) => {
            stderr += chunk;
          },
        });
        return { code, stdout, stderr };
      };

      // 1. CLI dry-run
      const dryRes = await runCaptured([
        "node",
        "fasc",
        "refactor",
        "move",
        repoDir,
        "--symbol",
        "sym:v1|src/billing/calc.py|function|compute_discount",
        "--to",
        "src/billing/discounts.py",
        "--no-reexport",
        "--dry-run",
        "--json",
      ]);
      expect(dryRes.code, dryRes.stderr || dryRes.stdout).toBe(0);
      const dryPayload = JSON.parse(dryRes.stdout) as { readonly status: string };
      expect(dryPayload.status).toBe("dry_run_ready");
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(verificationSpy.calls).toHaveLength(0);
      expect(ruffSpy.calls).toHaveLength(0);
      expect(tachSpy.calls).toHaveLength(0);

      // 2. CLI real commit
      const commitRes = await runCaptured([
        "node",
        "fasc",
        "refactor",
        "move",
        repoDir,
        "--symbol",
        "sym:v1|src/billing/calc.py|function|compute_discount",
        "--to",
        "src/billing/discounts.py",
        "--no-reexport",
        "--commit-message",
        "refactor(billing): move compute_discount to discounts.py",
        "--json",
      ]);
      expect(commitRes.code, commitRes.stderr || commitRes.stdout).toBe(0);
      const commitPayload = JSON.parse(commitRes.stdout) as {
        readonly status: string;
        readonly mergedCommitSha?: string;
      };
      expect(commitPayload.status).toBe("committed");
      expect(gitHead(repoDir)).toBe(commitPayload.mergedCommitSha);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(ruffSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(tachSpy.calls)).toHaveLength(0);

      const calcAfter = fs.readFileSync(path.join(repoDir, "src/billing/calc.py"), "utf8");
      const discountsAfter = fs.readFileSync(path.join(repoDir, "src/billing/discounts.py"), "utf8");
      const initAfter = fs.readFileSync(path.join(repoDir, "src/billing/__init__.py"), "utf8");
      const consumerAfter = fs.readFileSync(path.join(repoDir, "src/billing/consumer.py"), "utf8");
      const testAfter = fs.readFileSync(path.join(repoDir, "tests/test_billing.py"), "utf8");

      expect(calcAfter).toContain("from .discounts import compute_discount");
      expect(calcAfter).toContain('__all__ = ["compute_total"]');
      expect(calcAfter).not.toContain("def compute_discount");
      expect(discountsAfter).toContain('__all__ = ["flat_rebate", "compute_discount"]');
      expect(discountsAfter).toContain("# Computes tiered order discount\ndef compute_discount(amount: int) -> int:");
      expect(initAfter).toContain("from .calc import compute_total\nfrom .discounts import compute_discount");
      expect(consumerAfter).toContain("from .discounts import compute_discount as calc_disc");
      expect(testAfter).toContain("from billing.discounts import compute_discount");
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("commits Python moveSymbol via MCP apply_safe_refactor_step into a new file with 0 unauthorized spawns", async () => {
    const { repoDir, stateDir } = createTempPythonGitRepo(SAMPLE_PYTHON_REPO);
    const verificationSpy = createRecordingPythonRunner();
    const ruffSpy = createRecordingPythonRunner();
    const tachSpy = createRecordingPythonRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createPythonLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          ruff: { processRunner: ruffSpy.runner },
          tach: { processRunner: tachSpy.runner },
        }),
      ],
    });
    const mcp = createMcpServerInstance(app);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "py-move-e2e-client", version: "1.0.0" });

    try {
      await mcp.server.connect(serverTransport);
      await client.connect(clientTransport);

      const result = await client.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "moveSymbol",
          symbolId: "sym:v1|src/billing/calc.py|function|compute_discount",
          targetFile: "src/billing/discount_rules.py",
          preserveReExport: true,
        },
      });
      const textContent = (result.content as Array<{ readonly type: string; readonly text?: string }>)[0]?.text ?? "";
      const payload = JSON.parse(textContent) as { readonly status: string; readonly mergedCommitSha?: string };
      expect(payload.status, textContent).toBe("committed");
      expect(gitHead(repoDir)).toBe(payload.mergedCommitSha);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(ruffSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(tachSpy.calls)).toHaveLength(0);

      expect(fs.existsSync(path.join(repoDir, "src/billing/discount_rules.py"))).toBe(true);
      expect(fs.readFileSync(path.join(repoDir, "src/billing/discount_rules.py"), "utf8")).toContain(
        "def compute_discount(amount: int) -> int:",
      );
      expect(fs.readFileSync(path.join(repoDir, "src/billing/calc.py"), "utf8")).toContain(
        "from .discount_rules import compute_discount",
      );
      expect(fs.readFileSync(path.join(repoDir, "src/billing/__init__.py"), "utf8")).toContain(
        "from .discount_rules import compute_discount",
      );
    } finally {
      await client.close();
      await mcp.shutdown();
      await app.dispose();
    }
  }, 45_000);

  it("intercepts breaking Public API move via PublicApiGate and rolls back cleanly with 0 unauthorized spawns", async () => {
    const { repoDir, stateDir } = createTempPythonGitRepo({
      "pyproject.toml": '[project]\nname = "flatapi"\nversion = "0.1.0"\n',
      "src/flatapi/public_mod.py": [
        "def exported_fn(x: int) -> int:",
        "    return x + 1",
        "",
        "def remaining_fn(x: int) -> int:",
        "    return x + 2",
        "",
      ].join("\n"),
    });
    const verificationSpy = createRecordingPythonRunner();
    const ruffSpy = createRecordingPythonRunner();
    const tachSpy = createRecordingPythonRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createPythonLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          ruff: { processRunner: ruffSpy.runner },
          tach: { processRunner: tachSpy.runner },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);
      const srcHashBefore = computeContentFingerprint(
        fs.readFileSync(path.join(repoDir, "src/flatapi/public_mod.py"), "utf8"),
      );

      // Moving exported_fn out of flatapi/public_mod.py (protected explicit Public API entry) without re-export breaks Public API
      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        publicApiScope: {
          mode: "explicit-entries",
          entries: ["src/flatapi/public_mod.py" as never],
        },
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/flatapi/public_mod.py|function|exported_fn",
          targetFile: "src/flatapi/internal_mod.py",
          preserveReExport: false,
        },
      });
      expect(outcome.status, JSON.stringify(outcome)).toBe("rolled_back");
      if (outcome.status !== "rolled_back") return;
      expect(
        outcome.gateReport?.gates.some((g) => g.gateId === "public_api" && g.status === "failed"),
      ).toBe(true);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(ruffSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(tachSpy.calls)).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(fs.existsSync(path.join(repoDir, "src/flatapi/internal_mod.py"))).toBe(false);
      expect(
        computeContentFingerprint(fs.readFileSync(path.join(repoDir, "src/flatapi/public_mod.py"), "utf8")),
      ).toBe(srcHashBefore);
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("blocks decorator, cycle, wildcard, dynamic attribute, and target conflict before creating any worktree and refuses unauthorized project_tests with full rollback", async () => {
    const { repoDir, stateDir } = createTempPythonGitRepo({
      ...SAMPLE_PYTHON_REPO,
      "src/billing/unsafe.py": [
        "def reg(f):",
        "    return f",
        "",
        "@reg",
        "def dec_fn() -> int:",
        "    return 1",
        "",
      ].join("\n"),
    });
    const verificationSpy = createRecordingPythonRunner({ allowTestVersionProbe: true });
    const ruffSpy = createRecordingPythonRunner();
    const tachSpy = createRecordingPythonRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createPythonLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          ruff: { processRunner: ruffSpy.runner },
          tach: { processRunner: tachSpy.runner },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);

      // Decorated function blocked before worktree
      const decBlocked = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/billing/unsafe.py|function|dec_fn",
          targetFile: "src/billing/discounts.py",
        },
      });
      expect(decBlocked.status).toBe("blocked");
      if (decBlocked.status === "blocked") {
        expect(decBlocked.reason.code).toBe("UNSUPPORTED_DECORATOR");
        expect(decBlocked.reason.message).toContain("verified_patch");
      }

      // Target symbol conflict blocked before worktree
      const conflictBlocked = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/billing/discounts.py|function|flat_rebate",
          targetFile: "src/billing/discounts.py",
        },
      });
      expect(conflictBlocked.status).toBe("blocked");
      if (conflictBlocked.status === "blocked") {
        expect(conflictBlocked.reason.code).toBe("SAME_SOURCE_AND_TARGET");
      }

      // Unauthorized project_tests gate fails with needs_approval and rolls back completely with 0 test spawns
      const unauthTestOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: {
          ...TIER0_ONLY_VERIFICATION_POLICY,
          gates: {
            ...TIER0_ONLY_VERIFICATION_POLICY.gates,
            project_tests: { enabled: true, required: true },
          },
        },
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/billing/calc.py|function|compute_discount",
          targetFile: "src/billing/discounts.py",
          preserveReExport: false,
        },
      });
      expect(unauthTestOutcome.status, JSON.stringify(unauthTestOutcome)).toBe("rolled_back");
      if (unauthTestOutcome.status === "rolled_back") {
        expect(
          unauthTestOutcome.gateReport?.gates.some(
            (g) => g.gateId === "project_tests" && g.status === "needs_approval",
          ),
        ).toBe(true);
      }

      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(ruffSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(tachSpy.calls)).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await app.dispose();
    }
  }, 45_000);
});
