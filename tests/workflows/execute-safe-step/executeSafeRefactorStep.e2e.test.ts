import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTypeScriptProjectDetector,
  createTypeScriptStaticAnalysisProvider,
  createTypeScriptVerificationSupport,
} from "../../../src/languages/typescript/public.js";
import {
  applyTransformPlan,
  planMoveSymbol,
  planRenameSymbol,
} from "../../../src/languages/typescript/transforms/planApplier.js";
import { openAnalysisSession } from "../../../src/modules/analysis/public.js";
import { createSandboxManager } from "../../../src/modules/sandbox/public.js";
import { runVerificationPipeline } from "../../../src/modules/verification/public.js";
import { inspectWorkspace } from "../../../src/modules/workspace/public.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import { createInMemoryEvidenceStore } from "../../../src/workflows/evidence/index.js";
import { executeSafeRefactorStep } from "../../../src/workflows/execute-safe-step/index.js";
import type {
  ExecuteSafeRefactorPorts,
  SafeRefactorOutcome,
} from "../../../src/workflows/execute-safe-step/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../..");
const FIXTURE_DIR = path.join(REPO_ROOT, "fixtures", "messy-monolith");
const BUILD_NOTICE_SYMBOL = "sym:v1|src/godService.ts|function|buildCustomerNotice";

const tempDirsToCleanup: string[] = [];

function wp(raw: string): WorkspacePath {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid workspace path: ${raw}`);
  }
  return result.value;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempGitFixtureRepo(): {
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "refact-m6-e2e-"));
  tempDirsToCleanup.push(baseDir);

  const repoDir = path.join(baseDir, "repo");
  const managedTempRoot = path.join(baseDir, "sandbox-temp");
  fs.mkdirSync(managedTempRoot, { recursive: true });
  fs.cpSync(FIXTURE_DIR, repoDir, { recursive: true });

  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Refact E2E Bot"]);
  git(repoDir, ["config", "user.email", "bot@example.com"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "initial fixture commit"]);

  const initialSha = git(repoDir, ["rev-parse", "HEAD"]);
  return { repoDir, managedTempRoot, initialSha };
}

function snapshotRepoBytes(rootDir: string): Map<string, Buffer> {
  const snapshot = new Map<string, Buffer>();
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, abs).split(path.sep).join("/");
        snapshot.set(rel, fs.readFileSync(abs));
      }
    }
  };
  walk(rootDir);
  return snapshot;
}

function assertSnapshotsByteIdentical(
  before: Map<string, Buffer>,
  after: Map<string, Buffer>,
): void {
  expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  for (const [relPath, beforeBytes] of before.entries()) {
    const afterBytes = after.get(relPath);
    expect(afterBytes, `Missing file '${relPath}' after rollback`).toBeDefined();
    if (afterBytes !== undefined) {
      expect(Buffer.compare(beforeBytes, afterBytes), `File '${relPath}' byte-changed!`).toBe(0);
    }
  }
}

function assertCleanGitAndNoLeakedSandboxResources(repoDir: string): void {
  expect(git(repoDir, ["status", "--porcelain"])).toBe("");
  const worktrees = git(repoDir, ["worktree", "list", "--porcelain"])
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "));
  expect(worktrees).toHaveLength(1);
  const branches = git(repoDir, ["branch", "--list", "fasc/*"]);
  expect(branches).toBe("");
}

function assertNoHostPathsLeaked(serialized: string, repoDir: string, managedTempRoot: string): void {
  const lower = serialized.toLowerCase();
  const variants = [
    repoDir,
    repoDir.split(path.sep).join("/"),
    managedTempRoot,
    managedTempRoot.split(path.sep).join("/"),
  ];
  for (const variant of variants) {
    expect(lower).not.toContain(variant.toLowerCase());
  }
  expect(serialized).not.toMatch(/[a-zA-Z]:\\\\/);
}

afterEach(() => {
  while (tempDirsToCleanup.length > 0) {
    const dir = tempDirsToCleanup.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("executeSafeRefactorStep real Git repository E2E", () => {
  it("moves buildCustomerNotice from godService.ts, merges exactly 1 commit onto main, passes tests, and persists sanitized Evidence", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitFixtureRepo();
    const initialCount = Number(git(repoDir, ["rev-list", "--count", "HEAD"]));

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "moveSymbol",
        symbolId: BUILD_NOTICE_SYMBOL,
        targetFile: "src/customerNotice.ts",
        preserveReExport: true,
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
        reason: "Authorize running offline node:test suite in temporary fixture repository.",
      },
    });

    expect(outcome.status).toBe("committed");
    if (outcome.status === "committed") {
      expect(outcome.baseSha).toBe(initialSha);
      expect(outcome.mergedCommitSha).not.toBe(initialSha);
      expect(outcome.gateReport.decision).toBe("safe_to_commit");
      expect(outcome.gateReport.gates.map((g) => [g.gateId, g.status])).toEqual([
        ["typecheck", "passed"],
        ["public_api", "passed"],
        ["architecture_fitness", "passed"],
        ["external_checks", "skipped"],
        ["project_tests", "passed"],
      ]);
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(outcome.mergedCommitSha);
    }

    const finalCount = Number(git(repoDir, ["rev-list", "--count", "HEAD"]));
    expect(finalCount).toBe(initialCount + 1);
    expect(fs.existsSync(path.join(repoDir, "src", "customerNotice.ts"))).toBe(true);
    assertCleanGitAndNoLeakedSandboxResources(repoDir);

    // Run fixture's own offline node:test suite directly on main after merge.
    const testOutput = execFileSync(process.execPath, ["--test", "tests/godService.test.ts"], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(testOutput).toContain("pass 5");

    // Verify Evidence is retrievable and leaks zero host absolute paths.
    const evidenceResult = await app.getEvidence({ evidenceId: outcome.evidenceId });
    expect(evidenceResult.ok).toBe(true);
    if (evidenceResult.ok) {
      expect(evidenceResult.value.schemaVersion).toBe("1.0");
      expect(evidenceResult.value.outcome).toBe("committed");
      expect(evidenceResult.value.transformReceipt?.syntaxVerified).toBe(true);
      assertNoHostPathsLeaked(JSON.stringify(evidenceResult.value), repoDir, managedTempRoot);
    }
  }, 45_000);

  it("blocks merge and rolls back cleanly with byte-for-byte zero changes on main when Public API breaks", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitFixtureRepo();
    const beforeSnapshot = snapshotRepoBytes(repoDir);

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    // Treat src/godService.ts as a public API entry and disable re-export -> removing buildCustomerNotice breaks Public API!
    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "moveSymbol",
        symbolId: BUILD_NOTICE_SYMBOL,
        targetFile: "src/customerNotice.ts",
        preserveReExport: false,
      },
      publicApiEntryFiles: [wp("src/godService.ts")],
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });

    expect(outcome.status).toBe("rolled_back");
    if (outcome.status === "rolled_back") {
      expect(outcome.reason.code).toBe("VERIFICATION_BLOCKED");
      const publicApiGate = outcome.gateReport?.gates.find((g) => g.gateId === "public_api");
      expect(publicApiGate?.status).toBe("failed");
      expect(publicApiGate?.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    }

    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
    assertCleanGitAndNoLeakedSandboxResources(repoDir);
    assertSnapshotsByteIdentical(beforeSnapshot, snapshotRepoBytes(repoDir));

    const evidenceResult = await app.getEvidence({ evidenceId: outcome.evidenceId });
    expect(evidenceResult.ok).toBe(true);
    if (evidenceResult.ok) {
      expect(evidenceResult.value.outcome).toBe("rolled_back");
      assertNoHostPathsLeaked(JSON.stringify(evidenceResult.value), repoDir, managedTempRoot);
    }
  }, 45_000);

  it("blocks merge and rolls back cleanly with byte-for-byte zero changes on main when a TypeScript type error is introduced in candidate worktree", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitFixtureRepo();
    const beforeSnapshot = snapshotRepoBytes(repoDir);

    const evidenceStore = createInMemoryEvidenceStore();
    const sandboxManager = createSandboxManager({ managedTempRoot });
    const tsUnitId = formatProjectUnitId({ languageId: TYPESCRIPT_LANGUAGE_ID, rootPath: "." });
    if (!tsUnitId.ok) {
      throw new Error(tsUnitId.error.message);
    }
    const tsDetector = createTypeScriptProjectDetector();
    const tsProvider = createTypeScriptStaticAnalysisProvider();
    const tsVerification = createTypeScriptVerificationSupport();
    const ports: ExecuteSafeRefactorPorts = {
      inspectWorkspace: (input) => inspectWorkspace({ ...input, projectDetectors: [tsDetector] }),
      openAnalysisSession: (input) =>
        openAnalysisSession({
          workspaceRootAbs: input.targetPath,
          projectUnit: input.projectUnit,
          provider: tsProvider,
          ...(input.readonlyDependencyLookupRoots !== undefined
            ? { readonlyDependencyLookupRoots: input.readonlyDependencyLookupRoots }
            : {}),
        }),
      planMoveSymbol,
      planRenameSymbol,
      applyTransformPlan: (input) => {
        const applied = applyTransformPlan(input);
        if (applied.ok && input.plan.operation === "moveSymbol") {
          // Deliberately inject a real TypeScript type error (TS2322) into the isolated candidate worktree.
          const targetAbs = path.join(input.workspaceRoot, input.plan.targetFile);
          fs.appendFileSync(
            targetAbs,
            '\nexport const deliberateTypeError: number = "not-a-number";\n',
            "utf8",
          );
        }
        return applied;
      },
      testCommandResolver: ({ workspaceRootAbs, projectRootAbs }) =>
        tsVerification.resolveTestCommand({
          workspaceRootAbs,
          projectRootAbs,
          projectUnit: {
            projectId: tsUnitId.value,
            language: TYPESCRIPT_LANGUAGE_ID,
            ecosystem: "node",
            displayName: "TypeScript (root)",
            rootPath: ".",
            configFiles: [],
            sourceRoots: ["."],
            manifestPath: null,
            graphGranularity: "file",
          },
        }),
      sandboxManager,
      runVerificationPipeline,
      evidenceStore,
    };

    const outcome = await executeSafeRefactorStep(ports, {
      targetPath: repoDir,
      transform: {
        kind: "moveSymbol",
        symbolId: BUILD_NOTICE_SYMBOL,
        targetFile: "src/customerNotice.ts",
        preserveReExport: true,
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "e2e-test",
      },
    });

    expect(outcome.status).toBe("rolled_back");
    if (outcome.status === "rolled_back") {
      expect(outcome.reason.code).toBe("VERIFICATION_BLOCKED");
      const typeCheckGate = outcome.gateReport?.gates.find((g) => g.gateId === "typecheck");
      expect(typeCheckGate?.status).toBe("failed");
      expect(typeCheckGate?.reasonCode).toBe("NEW_TYPE_ERRORS");
    }

    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
    assertCleanGitAndNoLeakedSandboxResources(repoDir);
    assertSnapshotsByteIdentical(beforeSnapshot, snapshotRepoBytes(repoDir));

    const stored = await evidenceStore.getById(outcome.evidenceId);
    expect(stored?.outcome).toBe("rolled_back");
    assertNoHostPathsLeaked(JSON.stringify(stored), repoDir, managedTempRoot);
  }, 45_000);

  it("supports CLI `refactor move` with --dry-run, fail-closed without --allow-exec, and committed with --allow-exec", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempGitFixtureRepo();
    const app = createApplication({ sandboxOptions: { managedTempRoot } });

    const captureCli = async (args: readonly string[]) => {
      let stdout = "";
      let stderr = "";
      const exitCode = await runCli(["node", "fasc", ...args], app, {
        writeStdout: (text) => {
          stdout += text;
        },
        writeStderr: (text) => {
          stderr += text;
        },
      });
      return { exitCode, stdout, stderr };
    };

    // 1. --dry-run previews plan without touching Git
    const dryRun = await captureCli([
      "refactor",
      "move",
      repoDir,
      "--symbol",
      BUILD_NOTICE_SYMBOL,
      "--to",
      "src/customerNotice.ts",
      "--dry-run",
      "--json",
    ]);
    expect(dryRun.exitCode, dryRun.stderr).toBe(0);
    expect(dryRun.stderr).toBe("");
    assertNoHostPathsLeaked(dryRun.stdout, repoDir, managedTempRoot);
    const dryParsed = JSON.parse(dryRun.stdout) as SafeRefactorOutcome;
    expect(dryParsed.status).toBe("dry_run_ready");
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);

    // 2. Without --allow-exec -> project_tests needs_approval -> rolled_back (exit 1)
    const unauth = await captureCli([
      "refactor",
      "move",
      repoDir,
      "--symbol",
      BUILD_NOTICE_SYMBOL,
      "--to",
      "src/customerNotice.ts",
      "--json",
    ]);
    expect(unauth.exitCode).toBe(1);
    const unauthParsed = JSON.parse(unauth.stdout) as SafeRefactorOutcome;
    expect(unauthParsed.status).toBe("rolled_back");
    if (unauthParsed.status === "rolled_back") {
      expect(unauthParsed.reason.code).toBe("VERIFICATION_REQUIRES_APPROVAL");
    }
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);

    // 3. With --allow-exec -> committed (exit 0) and +1 commit on main
    const execRun = await captureCli([
      "refactor",
      "move",
      repoDir,
      "--symbol",
      BUILD_NOTICE_SYMBOL,
      "--to",
      "src/customerNotice.ts",
      "--allow-exec",
      "--json",
    ]);
    expect(execRun.exitCode, execRun.stderr).toBe(0);
    assertNoHostPathsLeaked(execRun.stdout, repoDir, managedTempRoot);
    const execParsed = JSON.parse(execRun.stdout) as SafeRefactorOutcome;
    expect(execParsed.status).toBe("committed");
    expect(git(repoDir, ["rev-parse", "HEAD"])).not.toBe(initialSha);
    assertCleanGitAndNoLeakedSandboxResources(repoDir);
  }, 60_000);
});
