import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { AnalyzeWorkspaceReport } from "../../src/workflows/analyze-workspace/index.js";
import type { PlanRefactorReport } from "../../src/workflows/plan-refactor/index.js";
import type { VerifyWorkspaceReport } from "../../src/workflows/verify-workspace/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const DIST_CLI_ENTRY = path.join(REPO_ROOT, "dist", "composition", "cliEntry.js");
const MESSY_MONOLITH_REL = path.join("fixtures", "messy-monolith");

interface CliExecutionResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function resolveTscBin(): string {
  const pkgJsonPath = path.join(REPO_ROOT, "node_modules", "typescript", "package.json");
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
    bin: Record<string, string>;
  };
  const relativeBin = pkgJson.bin.tsc;
  if (!relativeBin) {
    throw new Error("Could not resolve local tsc binary.");
  }
  return path.join(REPO_ROOT, "node_modules", "typescript", relativeBin);
}

function runCompiledCli(args: readonly string[]): CliExecutionResult {
  try {
    const stdout = execFileSync(process.execPath, [DIST_CLI_ENTRY, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      "stdout" in error &&
      "stderr" in error
    ) {
      const err = error as {
        status: number | null;
        stdout: string | Buffer;
        stderr: string | Buffer;
      };
      return {
        status: err.status ?? 1,
        stdout: String(err.stdout),
        stderr: String(err.stderr),
      };
    }
    throw error;
  }
}

function assertNoHostAbsolutePathLeak(output: string): void {
  const canonicalRoot = fs.realpathSync.native(REPO_ROOT);
  const posixRoot = canonicalRoot.split(path.sep).join("/");
  expect(output.toLowerCase()).not.toContain(canonicalRoot.toLowerCase());
  expect(output.toLowerCase()).not.toContain(posixRoot.toLowerCase());
  expect(output).not.toMatch(/[a-zA-Z]:\\/);
}

describe("compiled CLI E2E (dist/composition/cliEntry.js)", () => {
  beforeAll(() => {
    execFileSync(process.execPath, [resolveTscBin(), "-p", "tsconfig.build.json"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
    expect(fs.existsSync(DIST_CLI_ENTRY)).toBe(true);
  }, 30_000);

  it("runs `doctor` cleanly against fixtures/messy-monolith without leaking absolute paths", () => {
    const result = runCompiledCli(["doctor", MESSY_MONOLITH_REL]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Workspace: messy-monolith");
    expect(result.stdout).toContain("TsConfig: tsconfig.json");
    assertNoHostAbsolutePathLeak(result.stdout);
  });

  it("runs `analyze --json` deterministically with valid JSON, expected findings, and zero absolute path leaks", () => {
    const run1 = runCompiledCli(["analyze", MESSY_MONOLITH_REL, "--json"]);
    const run2 = runCompiledCli(["analyze", MESSY_MONOLITH_REL, "--json"]);

    expect(run1.status, run1.stderr).toBe(0);
    expect(run1.stderr).toBe("");
    expect(run2.status, run2.stderr).toBe(0);
    expect(run1.stdout).toBe(run2.stdout);

    assertNoHostAbsolutePathLeak(run1.stdout);

    const parsed = JSON.parse(run1.stdout) as AnalyzeWorkspaceReport;
    expect(parsed.schemaVersion).toBe("1.0");
    expect(parsed.workspace.name).toBe("messy-monolith");
    expect(parsed.dependencyGraph.cycles).toHaveLength(1);
    expect(parsed.dependencyGraph.cycles[0]?.files).toEqual([
      "src/billingFlow.ts",
      "src/orderFlow.ts",
    ]);
    expect(
      parsed.unknowns.items.some(
        (item) => item.category === "dynamic_import" && item.file === "src/dynamicLoader.ts",
      ),
    ).toBe(true);
    expect(
      parsed.unknowns.items.some(
        (item) => item.category === "explicit_any" && item.file === "src/legacyTypes.ts",
      ),
    ).toBe(true);
    expect(parsed.limitations.length).toBeGreaterThan(0);
  });

  it("returns stable non-zero exit codes and writes diagnostics to stderr on failures", () => {
    const missingWorkspace = runCompiledCli(["analyze", "fixtures/does-not-exist-workspace"]);
    expect(missingWorkspace.status).toBe(1);
    expect(missingWorkspace.stdout).toBe("");
    expect(missingWorkspace.stderr).toContain("WORKSPACE_ROOT_NOT_FOUND");
    assertNoHostAbsolutePathLeak(missingWorkspace.stderr);

    const missingArg = runCompiledCli(["analyze"]);
    expect(missingArg.status).toBe(2);
    expect(missingArg.stdout).toBe("");
    expect(missingArg.stderr.length).toBeGreaterThan(0);

    const blankArg = runCompiledCli(["analyze", "   "]);
    expect(blankArg.status).toBe(2);
    expect(blankArg.stdout).toBe("");
    expect(blankArg.stderr).toContain("INVALID_ARGUMENTS");
  });

  it("runs `plan --json` deterministically, isolates blocked dynamicLoader and orderFlow<->billingFlow cycle, and leaks no absolute paths", () => {
    const run1 = runCompiledCli(["plan", MESSY_MONOLITH_REL, "--json"]);
    const run2 = runCompiledCli(["plan", MESSY_MONOLITH_REL, "--json"]);

    expect(run1.status, run1.stderr).toBe(0);
    expect(run1.stderr).toBe("");
    expect(run2.status, run2.stderr).toBe(0);
    expect(run1.stdout).toBe(run2.stdout);
    assertNoHostAbsolutePathLeak(run1.stdout);

    const parsed = JSON.parse(run1.stdout) as PlanRefactorReport;
    expect(parsed.schemaVersion).toBe("1.0");
    expect(parsed.workspace.name).toBe("messy-monolith");
    expect(parsed.diagnostics.summary.errorCount).toBe(0);

    // dynamicLoader.ts has blocking dynamic_import -> must be blocked and NOT in safeSteps.
    expect(parsed.plan.blockedFiles.map((item) => item.file)).toEqual(["src/dynamicLoader.ts"]);
    expect(parsed.plan.safeSteps.some((step) => step.file === "src/dynamicLoader.ts")).toBe(false);

    // billingFlow.ts <-> orderFlow.ts cycle -> must be in cycleBreakSteps and NOT in safeSteps.
    expect(parsed.plan.cycleBreakSteps).toHaveLength(1);
    expect(parsed.plan.cycleBreakSteps[0]?.files).toEqual([
      "src/billingFlow.ts",
      "src/orderFlow.ts",
    ]);
    expect(
      parsed.plan.safeSteps.some(
        (step) => step.file === "src/billingFlow.ts" || step.file === "src/orderFlow.ts",
      ),
    ).toBe(false);

    // Safe steps exist and are ordered bottom-up (index.ts depends on leaves so comes after leaves).
    expect(parsed.plan.safeSteps.length).toBeGreaterThan(0);
    const indexStep = parsed.plan.safeSteps.find((step) => step.file === "src/index.ts");
    const godStep = parsed.plan.safeSteps.find((step) => step.file === "src/godService.ts");
    expect(indexStep).toBeDefined();
    expect(godStep).toBeDefined();
    if (indexStep !== undefined && godStep !== undefined) {
      expect(godStep.order).toBeLessThan(indexStep.order);
    }

    // Text mode also succeeds cleanly with zero absolute path leaks.
    const textRun = runCompiledCli(["plan", MESSY_MONOLITH_REL]);
    expect(textRun.status, textRun.stderr).toBe(0);
    expect(textRun.stderr).toBe("");
    expect(textRun.stdout).toContain("Blocked Files");
    expect(textRun.stdout).toContain("Cycle-Break Prerequisites");
    expect(textRun.stdout).toContain("Safe Micro-Refactor Steps");
    assertNoHostAbsolutePathLeak(textRun.stdout);
  });

  it("runs `verify --json` requiring approval by default and passes with `--allow-exec`, with zero absolute path leaks", () => {
    const defaultJson = runCompiledCli(["verify", MESSY_MONOLITH_REL, "--json"]);
    expect(defaultJson.status).toBe(1);
    expect(defaultJson.stderr).toBe("");
    assertNoHostAbsolutePathLeak(defaultJson.stdout);

    const parsedDefault = JSON.parse(defaultJson.stdout) as VerifyWorkspaceReport;
    expect(parsedDefault.schemaVersion).toBe("1.0");
    expect(parsedDefault.workspace.name).toBe("messy-monolith");
    expect(parsedDefault.verification.decision).toBe("requires_human_approval");
    expect(parsedDefault.verification.gates.map((g) => [g.gateId, g.status])).toEqual([
      ["typecheck", "passed"],
      ["public_api", "skipped"],
      ["project_tests", "needs_approval"],
    ]);

    const defaultText = runCompiledCli(["verify", MESSY_MONOLITH_REL]);
    expect(defaultText.status).toBe(1);
    expect(defaultText.stderr).toBe("");
    expect(defaultText.stdout).toContain("Decision: requires_human_approval");
    expect(defaultText.stdout).toContain("--allow-exec");
    assertNoHostAbsolutePathLeak(defaultText.stdout);

    const authorizedJson = runCompiledCli([
      "verify",
      MESSY_MONOLITH_REL,
      "--allow-exec",
      "--json",
    ]);
    expect(authorizedJson.status, authorizedJson.stderr).toBe(0);
    expect(authorizedJson.stderr).toBe("");
    assertNoHostAbsolutePathLeak(authorizedJson.stdout);

    const parsedAuthorized = JSON.parse(authorizedJson.stdout) as VerifyWorkspaceReport;
    expect(parsedAuthorized.verification.decision).toBe("safe_to_commit");
    expect(parsedAuthorized.verification.gates.map((g) => [g.gateId, g.status])).toEqual([
      ["typecheck", "passed"],
      ["public_api", "skipped"],
      ["project_tests", "passed"],
    ]);
  }, 30_000);
});
