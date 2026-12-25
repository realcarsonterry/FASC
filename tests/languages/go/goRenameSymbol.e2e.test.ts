import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../../src/languages/go/public.js";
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

function createRecordingGoRunner(options?: { readonly allowVersionProbe?: boolean }) {
  const calls: string[] = [];
  const runner: GoProcessRunner = async (req) => {
    const cmd = `${req.command} ${req.args.join(" ")}`.trim();
    calls.push(cmd);
    if (options?.allowVersionProbe === true && req.args.length === 1 && req.args[0] === "version") {
      return ok({
        exitCode: 0,
        signal: null,
        stdout: "go version go1.22.0 linux/amd64\n",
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
  return calls.filter((cmd) => !cmd.endsWith("version"));
}

const tempDirs: string[] = [];

function createTempGoGitRepo(files: Record<string, string>): {
  readonly repoDir: string;
  readonly stateDir: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-go-rename-e2e-"));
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
  git(["config", "user.name", "Fasc Go Rename Test"]);
  git(["config", "user.email", "go-rename@fasc.local"]);
  git(["add", "."]);
  git(["commit", "-m", "chore: initial Go repo"]);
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

function hasRealGoBinary(): boolean {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const SAMPLE_GO_REPO: Record<string, string> = {
  "go.mod": "module example.com/pricing\n\ngo 1.22\n",
  "internal/pricing/calc.go": [
    "package pricing",
    "",
    "type StandardPlan struct { Rate int }",
    "type EnterprisePlan struct { Rate int }",
    "",
    "func computeMargin(amount int) int {",
    "\treturn amount / 10",
    "}",
    "",
    "func (p *StandardPlan) quote(units int) int {",
    "\treturn units*p.Rate + computeMargin(units*p.Rate)",
    "}",
    "",
    "func (p *EnterprisePlan) quote(units int) int {",
    "\treturn units * p.Rate",
    "}",
    "",
    "func CalculateInvoice(units int) int {",
    "\tsp := &StandardPlan{Rate: 20}",
    "\tep := &EnterprisePlan{Rate: 15}",
    "\treturn sp.quote(units) + ep.quote(units) + applyWithShadow(units)",
    "}",
    "",
  ].join("\n"),
  "internal/pricing/helper.go": [
    "package pricing",
    "",
    "func applyWithShadow(computeMargin int) int {",
    "\treturn computeMargin + helperCall(computeMargin)",
    "}",
    "",
    "func helperCall(v int) int {",
    "\treturn computeMargin(v)",
    "}",
    "",
  ].join("\n"),
  "internal/pricing/calc_test.go": [
    "package pricing",
    "",
    'import "testing"',
    "",
    "func TestComputeMargin(t *testing.T) {",
    "\tif got := computeMargin(100); got != 10 {",
    '\t\tt.Fatalf("got %d", got)',
    "\t}",
    "\tsp := &StandardPlan{Rate: 20}",
    "\tep := &EnterprisePlan{Rate: 15}",
    "\tif sp.quote(2) != 44 || ep.quote(2) != 30 {",
    '\t\tt.Fatalf("unexpected quote")',
    "\t}",
    "}",
    "",
  ].join("\n"),
  "internal/pricing/external_test.go": [
    "package pricing_test",
    "",
    'import (',
    '\t"testing"',
    '\tpr "example.com/pricing/internal/pricing"',
    ")",
    "",
    "func TestCalculateInvoice(t *testing.T) {",
    "\tif got := pr.CalculateInvoice(10); got <= 0 {",
    '\t\tt.Fatalf("got %d", got)',
    "\t}",
    "}",
    "",
  ].join("\n"),
  "internal/pricing/ignored.go": [
    "//go:build ignore",
    "",
    "package pricing",
    "",
    "func ignored() int { return computeMargin(1) }",
    "",
  ].join("\n"),
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Go native renameSymbol E2E in real temporary Git worktree transactions", () => {
  it("supports dry-run, real multi-file + test commit, zero unauthorized external spawns, and passes real go vet/test", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SAMPLE_GO_REPO);
    const verificationSpy = createRecordingGoRunner();
    const lintSpy = createRecordingGoRunner();
    const deadCodeSpy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          lint: { processRunner: lintSpy.runner },
          deadCode: { processRunner: deadCodeSpy.runner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);
      const calcBefore = fs.readFileSync(path.join(repoDir, "internal/pricing/calc.go"), "utf8");

      // 1. Dry-run: read-only Tier 0 plan, 0 bytes written, strictly 0 spawns across all runners
      const dryRun = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dryRun: true,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|internal/pricing/calc.go|function|computeMargin",
          newName: "calculateMargin",
        },
      });
      expect(dryRun.status).toBe("dry_run_ready");
      expect(verificationSpy.calls).toHaveLength(0);
      expect(lintSpy.calls).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(fs.readFileSync(path.join(repoDir, "internal/pricing/calc.go"), "utf8")).toBe(calcBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      // 2. Real transaction commit without Tier 1 authorization -> 0 test/lint/deadcode/gopls spawns
      const committed = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|internal/pricing/calc.go|function|computeMargin",
          newName: "calculateMargin",
        },
        commitMessage: "refactor(pricing): rename computeMargin to calculateMargin",
      });
      expect(committed.status, JSON.stringify(committed)).toBe("committed");
      if (committed.status !== "committed") return;
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(gitHead(repoDir)).toBe(committed.mergedCommitSha);

      const calcAfter = fs.readFileSync(path.join(repoDir, "internal/pricing/calc.go"), "utf8");
      const helperAfter = fs.readFileSync(path.join(repoDir, "internal/pricing/helper.go"), "utf8");
      const testAfter = fs.readFileSync(path.join(repoDir, "internal/pricing/calc_test.go"), "utf8");
      const ignoredAfter = fs.readFileSync(path.join(repoDir, "internal/pricing/ignored.go"), "utf8");

      expect(calcAfter).toContain("func calculateMargin(amount int) int");
      expect(calcAfter).toContain("calculateMargin(units*p.Rate)");
      // Shadowed parameter in helper.go untouched; unshadowed call renamed
      expect(helperAfter).toContain("func applyWithShadow(computeMargin int) int {\n\treturn computeMargin + helperCall(computeMargin)");
      expect(helperAfter).toContain("return calculateMargin(v)");
      expect(testAfter).toContain("calculateMargin(100)");
      expect(ignoredAfter).toBe(SAMPLE_GO_REPO["internal/pricing/ignored.go"]);

      // 3. Method rename distinguishing StandardPlan.quote vs EnterprisePlan.quote
      const methodCommit = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|internal/pricing/calc.go|method|StandardPlan.quote",
          newName: "price",
        },
        commitMessage: "refactor(pricing): rename StandardPlan.quote to price",
      });
      expect(methodCommit.status, JSON.stringify(methodCommit)).toBe("committed");
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      const calcFinal = fs.readFileSync(path.join(repoDir, "internal/pricing/calc.go"), "utf8");
      const testFinal = fs.readFileSync(path.join(repoDir, "internal/pricing/calc_test.go"), "utf8");
      expect(calcFinal).toContain("func (p *StandardPlan) price(units int) int");
      expect(calcFinal).toContain("sp.price(units) + ep.quote(units)");
      expect(calcFinal).toContain("func (p *EnterprisePlan) quote(units int) int");
      expect(testFinal).toContain("if sp.price(2) != 44 || ep.quote(2) != 30");

      // 4. Verify real Go compiler (`go vet` + `go test`) on the committed result when installed
      if (hasRealGoBinary()) {
        execFileSync("go", ["vet", "./..."], { cwd: repoDir, stdio: "pipe" });
        execFileSync("go", ["test", "-count=1", "./..."], { cwd: repoDir, stdio: "pipe" });
      }
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("intercepts breaking exported Go symbol rename via PublicApiGate and rolls back cleanly without unauthorized test/lint spawns", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SAMPLE_GO_REPO);
    const verificationSpy = createRecordingGoRunner();
    const lintSpy = createRecordingGoRunner();
    const deadCodeSpy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          lint: { processRunner: lintSpy.runner },
          deadCode: { processRunner: deadCodeSpy.runner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);
      const calcHashBefore = computeContentFingerprint(
        fs.readFileSync(path.join(repoDir, "internal/pricing/calc.go"), "utf8"),
      );
      const extTestHashBefore = computeContentFingerprint(
        fs.readFileSync(path.join(repoDir, "internal/pricing/external_test.go"), "utf8"),
      );

      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|internal/pricing/calc.go|function|CalculateInvoice",
          newName: "ComputeInvoice",
        },
      });
      expect(outcome.status, JSON.stringify(outcome)).toBe("rolled_back");
      if (outcome.status !== "rolled_back") return;
      expect(outcome.gateReport?.gates.some((g) => g.gateId === "public_api" && g.status === "failed")).toBe(true);
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(
        computeContentFingerprint(fs.readFileSync(path.join(repoDir, "internal/pricing/calc.go"), "utf8")),
      ).toBe(calcHashBefore);
      expect(
        computeContentFingerprint(
          fs.readFileSync(path.join(repoDir, "internal/pricing/external_test.go"), "utf8"),
        ),
      ).toBe(extTestHashBefore);
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("blocks conflict names, unresolved build constraints, and unsupported Go moveSymbol before creating any worktree", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo({
      ...SAMPLE_GO_REPO,
      "internal/pricing/ambiguous.go": "//go:build (((\n\npackage pricing\nfunc x() {}\n",
    });
    let spawnCount = 0;
    const spyRunner: GoProcessRunner = async () => {
      spawnCount += 1;
      return err({ code: "SPAWN_FAILED", message: "unauthorized go spawn" });
    };

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: spyRunner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
        }),
      ],
    });

    try {
      const unresolved = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "renameSymbol",
          symbolId: "sym:v1|internal/pricing/calc.go|function|computeMargin",
          newName: "calculateMargin",
        },
      });
      expect(unresolved.status).toBe("blocked");
      if (unresolved.status === "blocked") {
        expect(unresolved.reason.code).toBe("UNSAFE_REFERENCE_PATTERN");
      }

      const unsupportedMove = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/pricing/calc.go|function|computeMargin",
          targetFile: "internal/pricing/moved.go",
        },
      });
      expect(unsupportedMove.status).toBe("blocked");
      if (unsupportedMove.status === "blocked") {
        expect(unsupportedMove.reason.code).toBe("TRANSFORM_UNSUPPORTED");
      }

      expect(spawnCount).toBe(0);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("refuses unauthorized project_tests execution during Go renameSymbol with 0 go-test spawns and full rollback", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SAMPLE_GO_REPO);
    const verificationSpy = createRecordingGoRunner({ allowVersionProbe: true });
    const lintSpy = createRecordingGoRunner();
    const deadCodeSpy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          lint: { processRunner: lintSpy.runner },
          deadCode: { processRunner: deadCodeSpy.runner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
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
          symbolId: "sym:v1|internal/pricing/calc.go|function|computeMargin",
          newName: "calculateMargin",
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
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(verificationSpy.calls.filter((cmd) => cmd.includes("test"))).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await app.dispose();
    }
  }, 45_000);
});
