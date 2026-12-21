import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import { createLanguageRegistry } from "../../../src/languages/registry/public.js";
import { createTypeScriptLanguageAdapter } from "../../../src/languages/typescript/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../../src/modules/verification/public.js";
import {
  SANDBOX_SECURITY_BOUNDARY_NOTE,
  createSandboxManager,
} from "../../../src/modules/sandbox/public.js";
import { createSandboxManagerWithGitClient } from "../../../src/modules/sandbox/sandboxManager.js";
import { createGitClient } from "../../../src/platform/git-cli/gitClient.js";
import type { GitClient } from "../../../src/platform/git-cli/types.js";
import {
  createFileRepoWriteLock,
  resolveRepoLockFilePath,
} from "../../../src/platform/storage/index.js";
import { err } from "../../../src/shared/result.js";
import { createWorkflowPorts } from "../../../src/composition/createWorkflowPorts.js";
import { createInMemoryEvidenceStore } from "../../../src/workflows/evidence/index.js";
import { executeSafeRefactorStep } from "../../../src/workflows/execute-safe-step/index.js";
import { createInMemoryAnalysisSnapshotCache } from "../../../src/platform/storage/index.js";
import type { CachedProjectAnalysisSnapshot } from "../../../src/workflows/shared/analysisSnapshotCachePort.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  }).trim();
}

function listWorktrees(repoDir: string): readonly string[] {
  return runGit(repoDir, ["worktree", "list", "--porcelain"])
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "));
}

function initTsGitRepo(
  repoDir: string,
  options?: { readonly testScript?: string },
): { readonly initialSha: string; readonly originalIndex: string } {
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  const pkg: Record<string, unknown> = {
    name: "fault-injection-repo",
    version: "1.0.0",
    type: "module",
    scripts: { test: options?.testScript ?? 'node -e "process.exit(0)"' },
  };
  fs.writeFileSync(path.join(repoDir, "package.json"), JSON.stringify(pkg), "utf8");
  fs.writeFileSync(
    path.join(repoDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        allowImportingTsExtensions: true,
        strict: true,
        noEmit: true,
      },
      include: ["src/**/*.ts"],
    }),
    "utf8",
  );
  const originalIndex = "export function compute(x: number): number {\n  return x + 1;\n}\n";
  fs.writeFileSync(path.join(repoDir, "src", "index.ts"), originalIndex, "utf8");
  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "Fault Test"]);
  runGit(repoDir, ["config", "user.email", "fault@example.com"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "--no-verify", "-m", "chore: initial"]);
  return { initialSha: runGit(repoDir, ["rev-parse", "HEAD"]), originalIndex };
}

const TEST_AUTH = {
  granted: true as const,
  scope: "project_test_execution" as const,
  grantedBy: "fault-injection-test",
  reason: "Verify transactional fault injection and recovery",
};

function buildValidPatchTransform(originalIndex: string, replacement = "return x + 2;") {
  return {
    kind: "verifiedPatch" as const,
    mode: "refactor" as const,
    intent: "general_refactor" as const,
    operations: [
      {
        kind: "edit_hunks" as const,
        path: "src/index.ts",
        expectedBeforeFingerprint: computeContentFingerprint(originalIndex),
        hunks: [{ oldText: "return x + 1;", newText: replacement }],
      },
    ],
  };
}

function createCustomWorkflowHarness(gitClient: GitClient, managedTempRoot: string, coordRoot: string) {
  const lock = createFileRepoWriteLock({ coordinationRoot: coordRoot });
  const sandboxManager = createSandboxManagerWithGitClient(gitClient, {
    managedTempRoot,
    repoWriteLock: lock,
  });
  const tsAdapter = createTypeScriptLanguageAdapter();
  const regResult = createLanguageRegistry([tsAdapter]);
  if (!regResult.ok) {
    throw new Error(regResult.error.message);
  }
  const cache = createInMemoryAnalysisSnapshotCache<CachedProjectAnalysisSnapshot>(16);
  const ports = createWorkflowPorts({
    registry: regResult.value,
    sandboxManager,
    evidenceStore: createInMemoryEvidenceStore(),
    analysisSnapshotCache: {
      get: (k) => cache.get(k),
      set: (k, v) => cache.set(k, v),
      invalidateWorkspace: (id) => cache.invalidateRepo(id),
    },
  });
  return { ports, lock, sandboxManager, dispose: () => tsAdapter.dispose?.() };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
});

describe("fault injection & crash recovery (M34 34.5 / U-02)", () => {
  it("recovers safely after holder SIGKILL with orphan worktree and allows clean subsequent commit", async () => {
    const root = makeTempDir("fasc-fi-sigkill-");
    const repoDir = path.join(root, "repo");
    const stateRoot = path.join(root, "state");
    const coordRoot = path.join(root, "coord");
    const managedTempRoot = path.join(root, "wt");
    const { originalIndex } = initTsGitRepo(repoDir);

    // Create an orphan managed worktree + branch as if a prior process died mid-transaction.
    const orphanWt = path.join(managedTempRoot, "t_crash_victim");
    fs.mkdirSync(managedTempRoot, { recursive: true });
    runGit(repoDir, ["worktree", "add", "-b", "fasc/tx/t_crash_victim", orphanWt, "HEAD"]);

    // Spawn a real child holding the coordination lock, then SIGKILL it.
    const canonicalGitCommonDir = fs.realpathSync.native(path.join(repoDir, ".git"));
    const lockPath = resolveRepoLockFilePath(coordRoot, canonicalGitCommonDir);
    const child = spawn(
      process.execPath,
      [
        "-e",
        `const fs = require("node:fs"); const path = require("node:path");
         const p = process.argv[1];
         fs.mkdirSync(path.dirname(p), { recursive: true });
         const now = new Date().toISOString();
         fs.writeFileSync(p, JSON.stringify({ pid: process.pid, txId: "t_crash_victim", lockToken: "tok_dead", startedAt: now, heartbeatAt: now }) + "\\n", { flag: "wx" });
         process.stdout.write("HELD\\n");
         setInterval(() => {}, 1000);`,
        lockPath,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await new Promise<void>((resolve, reject) => {
      let buf = "";
      child.stdout.on("data", (d: Buffer) => {
        buf += d.toString("utf8");
        if (buf.includes("HELD")) resolve();
      });
      child.once("error", reject);
      child.once("exit", (c) => reject(new Error(`child exited early: ${String(c)}`)));
    });
    child.kill("SIGKILL");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));

    const app = createApplication({
      stateRoot,
      lockCoordinationRoot: coordRoot,
      sandboxOptions: { managedTempRoot },
    });
    try {
      const st = await app.sandboxStatus({ workspacePath: repoDir });
      expect(st.ok).toBe(true);
      if (st.ok) {
        expect(st.value.inventory.lockStatus.status).toBe("stale_dead_pid");
      }

      const recovered = await app.sandboxRecover({ workspacePath: repoDir, apply: true });
      expect(recovered.ok).toBe(true);
      if (recovered.ok) {
        expect(recovered.value.recovery.staleLockReleased).toBe(true);
        expect(recovered.value.recovery.removedWorktrees).toEqual(["t_crash_victim"]);
        expect(recovered.value.recovery.deletedBranches).toEqual(["fasc/tx/t_crash_victim"]);
      }

      // Subsequent write transaction commits cleanly with zero orphan worktrees.
      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: TEST_AUTH,
        transform: buildValidPatchTransform(originalIndex),
      });
      expect(outcome.status).toBe("committed");
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toContain("return x + 2;");
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("handles AbortSignal cancellation and subprocess timeout cleanly without leaking locks, worktrees, or mutating user files", async () => {
    const root = makeTempDir("fasc-fi-cancel-timeout-");
    const repoDir = path.join(root, "repo");
    const stateRoot = path.join(root, "state");
    const coordRoot = path.join(root, "coord");
    const managedTempRoot = path.join(root, "wt");
    const { initialSha, originalIndex } = initTsGitRepo(repoDir, {
      testScript: 'node -e "setInterval(() => {}, 1000)"',
    });

    const app = createApplication({
      stateRoot,
      lockCoordinationRoot: coordRoot,
      sandboxOptions: { managedTempRoot },
    });
    try {
      // 1) Pre-aborted / cancelled AbortSignal during transaction.
      const controller = new AbortController();
      controller.abort(new Error("user cancelled"));
      const cancelled = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        signal: controller.signal,
        transform: buildValidPatchTransform(originalIndex),
      });
      expect(["blocked", "rolled_back", "failed"]).toContain(cancelled.status);
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toBe(originalIndex);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      // Lock must be unlocked after cancellation.
      const stAfterCancel = await app.sandboxStatus({ workspacePath: repoDir });
      expect(stAfterCancel.ok).toBe(true);
      if (stAfterCancel.ok) {
        expect(stAfterCancel.value.inventory.lockStatus.status).toBe("unlocked");
      }

      // 2) Subprocess timeout in ProjectTestGate -> kills test tree, rolls back, releases lock & worktree.
      const timedOut = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: buildValidPatchTransform(originalIndex),
        verificationPolicy: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
          projectTests: {
            ...DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
            timeoutMs: 1_500,
          },
        },
        executionAuthorization: {
          granted: true,
          scope: "project_test_execution",
          grantedBy: "fault-injection-test",
          reason: "Verify timeout tree termination and rollback",
        },
      });
      expect(timedOut.status).toBe("rolled_back");
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toBe(originalIndex);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(runGit(repoDir, ["branch", "--list", "fasc/tx/*"])).toBe("");

      const stAfterTimeout = await app.sandboxStatus({ workspacePath: repoDir });
      expect(stAfterTimeout.ok).toBe(true);
      if (stAfterTimeout.ok) {
        expect(stAfterTimeout.value.inventory.lockStatus.status).toBe("unlocked");
      }
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("preserves user files and leaves zero orphan worktrees on injected disk write failure", async () => {
    const root = makeTempDir("fasc-fi-disk-write-");
    const repoDir = path.join(root, "repo");
    const coordRoot = path.join(root, "coord");
    const managedTempRoot = path.join(root, "wt");
    const { initialSha, originalIndex } = initTsGitRepo(repoDir);

    const harness = createCustomWorkflowHarness(createGitClient(), managedTempRoot, coordRoot);
    const diskFailPorts = {
      ...harness.ports.safeRefactorPorts,
      applyVerifiedPatch: async () => {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      },
    };
    try {
      const outcome = await executeSafeRefactorStep(diskFailPorts, {
        targetPath: repoDir,
        transform: buildValidPatchTransform(originalIndex),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.message).toMatch(/ENOSPC|no space/i);
      }
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toBe(originalIndex);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(runGit(repoDir, ["branch", "--list", "fasc/tx/*"])).toBe("");
      const canonicalGitCommonDir = fs.realpathSync.native(path.join(repoDir, ".git"));
      expect(harness.lock.inspect(canonicalGitCommonDir).status).toBe("unlocked");
    } finally {
      await harness.dispose();
    }
  }, 45_000);

  it("refuses to overwrite on pre-commit HEAD drift and rolls back cleanly while keeping external commit intact", async () => {
    const root = makeTempDir("fasc-fi-head-drift-");
    const repoDir = path.join(root, "repo");
    const coordRoot = path.join(root, "coord");
    const managedTempRoot = path.join(root, "wt");
    const { originalIndex } = initTsGitRepo(repoDir);

    const realGit = createGitClient();
    let driftedSha = "";
    const driftInjectingGit: GitClient = {
      ...realGit,
      commit: async (params) => {
        const res = await realGit.commit(params);
        // Right after candidate commit in worktree and BEFORE ff-merge, advance main repo HEAD!
        fs.writeFileSync(path.join(repoDir, "external.txt"), "external work\n", "utf8");
        runGit(repoDir, ["add", "external.txt"]);
        runGit(repoDir, ["commit", "--no-verify", "-m", "feat: concurrent external commit"]);
        driftedSha = runGit(repoDir, ["rev-parse", "HEAD"]);
        return res;
      },
    };

    const harness = createCustomWorkflowHarness(driftInjectingGit, managedTempRoot, coordRoot);
    try {
      const outcome = await executeSafeRefactorStep(harness.ports.safeRefactorPorts, {
        targetPath: repoDir,
        executionAuthorization: TEST_AUTH,
        transform: buildValidPatchTransform(originalIndex),
      });
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("MERGE_CONFLICT");
      }
      expect(driftedSha.length).toBeGreaterThan(0);
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(driftedSha);
      expect(fs.readFileSync(path.join(repoDir, "external.txt"), "utf8")).toBe("external work\n");
      expect(fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toBe(originalIndex);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(runGit(repoDir, ["branch", "--list", "fasc/tx/*"])).toBe("");
      const canonicalGitCommonDir = fs.realpathSync.native(path.join(repoDir, ".git"));
      expect(harness.lock.inspect(canonicalGitCommonDir).status).toBe("unlocked");
    } finally {
      await harness.dispose();
    }
  }, 45_000);

  it("reports committed_with_cleanup_warning (never rolled_back) on post-commit cleanup failure and recovers residuals safely", async () => {
    const root = makeTempDir("fasc-fi-post-cleanup-");
    const repoDir = path.join(root, "repo");
    const coordRoot = path.join(root, "coord");
    const managedTempRoot = path.join(root, "wt");
    const { originalIndex } = initTsGitRepo(repoDir);

    const realGit = createGitClient();
    const failCleanupGit: GitClient = {
      ...realGit,
      removeWorktree: async () =>
        err({
          code: "GIT_COMMAND_FAILED",
          message: "Simulated post-commit EBUSY lock on temporary worktree.",
        }),
    };

    const harness = createCustomWorkflowHarness(failCleanupGit, managedTempRoot, coordRoot);
    try {
      const outcome = await executeSafeRefactorStep(harness.ports.safeRefactorPorts, {
        targetPath: repoDir,
        executionAuthorization: TEST_AUTH,
        transform: buildValidPatchTransform(originalIndex),
      });
      // CRITICAL INVARIANT: must NEVER misreport rolled_back once commit landed on main branch!
      expect(outcome.status).toBe("committed_with_cleanup_warning");
      if (outcome.status !== "committed_with_cleanup_warning") {
        return;
      }
      expect(outcome.transactionState).toBe("committed_with_cleanup_pending");
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(outcome.mergedCommitSha);
      expect(fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toContain("return x + 2;");
      expect(outcome.manualRecovery.suggestedCommands.length).toBeGreaterThan(0);
      expect(outcome.cleanupDiagnostics.length).toBeGreaterThan(0);

      // Honest security boundary: isolation directory is explicitly NOT described as an OS security sandbox.
      expect(SANDBOX_SECURITY_BOUNDARY_NOTE).toMatch(/not an OS-level security sandbox/i);

      // Lock is released even when post-commit cleanup fails, so recovery can immediately clean residuals!
      const canonicalGitCommonDir = fs.realpathSync.native(path.join(repoDir, ".git"));
      expect(harness.lock.inspect(canonicalGitCommonDir).status).toBe("unlocked");

      const realManager = createSandboxManager({
        managedTempRoot,
        repoWriteLock: harness.lock,
      });
      const recover = await realManager.recoverStaleResources({
        workspacePath: repoDir,
        dryRun: false,
      });
      expect(recover.ok).toBe(true);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(runGit(repoDir, ["branch", "--list", "fasc/tx/*"])).toBe("");
      // Landed commit remains intact after recovery.
      expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(outcome.mergedCommitSha);
    } finally {
      await harness.dispose();
    }
  }, 45_000);
});
