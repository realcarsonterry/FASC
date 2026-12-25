import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-py-rename-e2e-"));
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
  git(["config", "user.name", "Fasc Python Rename Test"]);
  git(["config", "user.email", "py-rename@fasc.local"]);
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
  "pyproject.toml": '[project]\nname = "pricing"\nversion = "0.1.0"\n',
  "src/pricing/__init__.py": [
    "from .calc import calculate_invoice",
    "from .calc import compute_margin as public_margin",
    '__all__ = ["calculate_invoice", "public_margin"]',
    "",
  ].join("\n"),
  "src/pricing/calc.py": [
    '__all__ = ["compute_margin", "calculate_invoice"]',
    "",
    "def compute_margin(amount: int) -> int:",
    "    return amount // 10",
    "",
    "def calculate_invoice(units: int) -> int:",
    "    return units * 20 + compute_margin(units * 20)",
    "",
  ].join("\n"),
  "src/pricing/helper.py": [
    "from .calc import compute_margin",
    "from .calc import compute_margin as margin_alias",
    "",
    "def apply_with_shadow(compute_margin: int) -> int:",
    "    return compute_margin + helper_call(compute_margin)",
    "",
    "def helper_call(v: int) -> int:",
    "    return compute_margin(v) + margin_alias(v)",
    "",
  ].join("\n"),
  "tests/test_pricing.py": [
    "from pricing.calc import compute_margin",
    "import pricing",
    "",
    "def test_margin() -> None:",
    "    assert compute_margin(100) == 10",
    "    assert pricing.public_margin(100) == 10",
    "    assert pricing.calculate_invoice(2) == 44",
    "",
  ].join("\n"),
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Python native renameSymbol E2E in real temporary Git worktree transactions", () => {
  it("supports dry-run, real multi-file + alias + __all__ + shadowing commit, and 0 unauthorized external spawns", async () => {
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
      const calcBefore = fs.readFileSync(path.join(repoDir, "src/pricing/calc.py"), "utf8");

      // 1. Dry-run: pure read-only Tier 0 plan, 0 bytes written, 0 spawns
      const dryRun = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dryRun: true,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|src/pricing/calc.py|function|compute_margin",
          newName: "calculate_margin",
        },
      });
      expect(dryRun.status, JSON.stringify(dryRun)).toBe("dry_run_ready");
      expect(verificationSpy.calls).toHaveLength(0);
      expect(ruffSpy.calls).toHaveLength(0);
      expect(tachSpy.calls).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(fs.readFileSync(path.join(repoDir, "src/pricing/calc.py"), "utf8")).toBe(calcBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      // 2. Real transaction commit without Tier 1 authorization -> 0 unauthorized spawns
      const committed = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|src/pricing/calc.py|function|compute_margin",
          newName: "calculate_margin",
        },
        commitMessage: "refactor(pricing): rename compute_margin to calculate_margin",
      });
      expect(committed.status, JSON.stringify(committed)).toBe("committed");
      if (committed.status !== "committed") return;
      expect(nonProbeCalls(ruffSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(tachSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(gitHead(repoDir)).toBe(committed.mergedCommitSha);

      const initAfter = fs.readFileSync(path.join(repoDir, "src/pricing/__init__.py"), "utf8");
      const calcAfter = fs.readFileSync(path.join(repoDir, "src/pricing/calc.py"), "utf8");
      const helperAfter = fs.readFileSync(path.join(repoDir, "src/pricing/helper.py"), "utf8");
      const testAfter = fs.readFileSync(path.join(repoDir, "tests/test_pricing.py"), "utf8");

      expect(initAfter).toContain("from .calc import calculate_margin as public_margin");
      expect(initAfter).toContain('__all__ = ["calculate_invoice", "public_margin"]');
      expect(calcAfter).toContain('__all__ = ["calculate_margin", "calculate_invoice"]');
      expect(calcAfter).toContain("def calculate_margin(amount: int) -> int:");
      expect(calcAfter).toContain("calculate_margin(units * 20)");
      expect(helperAfter).toContain("from .calc import calculate_margin\n");
      expect(helperAfter).toContain("from .calc import calculate_margin as margin_alias");
      expect(helperAfter).toContain(
        "def apply_with_shadow(compute_margin: int) -> int:\n    return compute_margin + helper_call(compute_margin)",
      );
      expect(helperAfter).toContain("return calculate_margin(v) + margin_alias(v)");
      expect(testAfter).toContain("from pricing.calc import calculate_margin");
      expect(testAfter).toContain("assert calculate_margin(100) == 10");
      expect(testAfter).toContain("assert pricing.public_margin(100) == 10");
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("intercepts breaking Public API rename via PublicApiGate and rolls back cleanly with 0 unauthorized spawns", async () => {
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
      const initHashBefore = computeContentFingerprint(
        fs.readFileSync(path.join(repoDir, "src/pricing/__init__.py"), "utf8"),
      );
      const calcHashBefore = computeContentFingerprint(
        fs.readFileSync(path.join(repoDir, "src/pricing/calc.py"), "utf8"),
      );

      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|src/pricing/calc.py|function|calculate_invoice",
          newName: "compute_invoice",
        },
      });
      expect(outcome.status, JSON.stringify(outcome)).toBe("rolled_back");
      if (outcome.status !== "rolled_back") return;
      expect(
        outcome.gateReport?.gates.some((g) => g.gateId === "public_api" && g.status === "failed"),
      ).toBe(true);
      expect(nonProbeCalls(ruffSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(tachSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(
        computeContentFingerprint(fs.readFileSync(path.join(repoDir, "src/pricing/__init__.py"), "utf8")),
      ).toBe(initHashBefore);
      expect(
        computeContentFingerprint(fs.readFileSync(path.join(repoDir, "src/pricing/calc.py"), "utf8")),
      ).toBe(calcHashBefore);
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("blocks wildcard imports, dynamic reflection, and unsupported Python moveSymbol before creating any worktree", async () => {
    const { repoDir, stateDir } = createTempPythonGitRepo({
      ...SAMPLE_PYTHON_REPO,
      "src/pricing/star_consumer.py": "from .calc import *\n",
    });
    let spawnCount = 0;
    const spyRunner: PythonProcessRunner = async () => {
      spawnCount += 1;
      return err({ code: "SPAWN_FAILED", message: "unauthorized python spawn" });
    };

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createPythonLanguageAdapter({
          verification: { processRunner: spyRunner },
          ruff: { processRunner: spyRunner },
          tach: { processRunner: spyRunner },
        }),
      ],
    });

    try {
      const starBlocked = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|src/pricing/calc.py|function|compute_margin",
          newName: "calculate_margin",
        },
      });
      expect(starBlocked.status).toBe("blocked");
      if (starBlocked.status === "blocked") {
        expect(starBlocked.reason.code).toBe("UNSAFE_REFERENCE_PATTERN");
      }

      const moveBlocked = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/pricing/calc.py|function|compute_margin",
          targetFile: "src/pricing/moved.py",
        },
      });
      expect(moveBlocked.status).toBe("blocked");
      if (moveBlocked.status === "blocked") {
        expect(moveBlocked.reason.code).toBe("UNSAFE_REFERENCE_PATTERN");
      }

      expect(spawnCount).toBe(0);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("refuses unauthorized project_tests execution during Python renameSymbol with 0 test spawns and full rollback", async () => {
    const { repoDir, stateDir } = createTempPythonGitRepo(SAMPLE_PYTHON_REPO);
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
      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: {
          ...TIER0_ONLY_VERIFICATION_POLICY,
          gates: {
            ...TIER0_ONLY_VERIFICATION_POLICY.gates,
            project_tests: { enabled: true, required: true },
          },
        },
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|src/pricing/calc.py|function|compute_margin",
          newName: "calculate_margin",
        },
      });
      expect(outcome.status, JSON.stringify(outcome)).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(
          outcome.gateReport?.gates.some(
            (g) => g.gateId === "project_tests" && g.status === "needs_approval",
          ),
        ).toBe(true);
      }
      expect(nonProbeCalls(ruffSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(tachSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await app.dispose();
    }
  }, 45_000);
});
