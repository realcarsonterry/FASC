import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { resolveRepoLockFilePath } from "../../../src/platform/storage/index.js";

const tempDirs: string[] = [];

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempRepo(prefix: string): {
  readonly outer: string;
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly stateRoot: string;
  readonly initialSha: string;
} {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(outer);
  const repoDir = path.join(outer, "repo");
  const managedTempRoot = path.join(outer, "fasc");
  const stateRoot = path.join(outer, "state");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify(
      {
        name: "m15-ops-fixture",
        version: "1.0.0",
        type: "module",
        scripts: { test: "node --test test/math.test.mjs" },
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
          allowImportingTsExtensions: true,
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "src/index.ts": 'export { computeTotal } from "./math.ts";\n',
    "src/math.ts": [
      "export function computeTotal(price: number): number {",
      "  const fee = 5;",
      "  return price + fee;",
      "}",
      "",
    ].join("\n"),
    "test/math.test.mjs": [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { computeTotal } from "../src/index.ts";',
      'test("computeTotal adds flat fee", () => {',
      "  assert.equal(computeTotal(10), 15);",
      "});",
      "",
    ].join("\n"),
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  runGit(repoDir, ["init"]);
  runGit(repoDir, ["config", "user.name", "M15 Tester"]);
  runGit(repoDir, ["config", "user.email", "m15@example.com"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: initial commit"]);
  const initialSha = runGit(repoDir, ["rev-parse", "HEAD"]);

  return { outer, repoDir, managedTempRoot, stateRoot, initialSha };
}

async function execCliJson<T>(
  app: ReturnType<typeof createApplication>,
  args: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string; readonly json: T }> {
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
  return { exitCode, stdout, stderr, json: JSON.parse(stdout) as T };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("M15 cross-restart persistence, self-healing recovery, and safe rollback E2E", () => {
  it("persists sanitized evidence across application restarts and executes non-destructive dry-run + apply git revert", async () => {
    const { repoDir, managedTempRoot, stateRoot, initialSha } = createTempRepo("refact-m15-restart-");
    const originalMath = fs.readFileSync(path.join(repoDir, "src/math.ts"), "utf8");

    // Instance A: commit a real refactor via MCP apply_verified_patch, then dispose Instance A completely.
    const appA = createApplication({ stateRoot, sandboxOptions: { managedTempRoot } });
    const mcpA = createMcpServerInstance(appA);
    const clientA = new Client({ name: "m15-client-a", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpA.connect(serverTransport), clientA.connect(clientTransport)]);

    let committedEvidenceId = "";
    let committedSha = "";
    try {
      const patchRes = await clientA.callTool({
        name: "apply_verified_patch",
        arguments: {
          workspacePath: repoDir,
          mode: "refactor",
          intent: "split_module",
          operations: [
            {
              kind: "create",
              path: "src/fee.ts",
              content: "const PRIVATE_RATE_MARKER = 5;\nexport const FLAT_FEE = PRIVATE_RATE_MARKER;\n",
            },
            {
              kind: "edit_hunks",
              path: "src/math.ts",
              expectedBeforeFingerprint: computeContentFingerprint(originalMath),
              hunks: [
                {
                  oldText: "export function computeTotal(price: number): number {\n  const fee = 5;\n  return price + fee;\n}",
                  newText: 'import { FLAT_FEE } from "./fee.ts";\n\nexport function computeTotal(price: number): number {\n  return price + FLAT_FEE;\n}',
                },
              ],
            },
          ],
          allowProjectTestExecution: true,
        },
      });
      expect(patchRes.isError).not.toBe(true);
      const text = ((patchRes.content as readonly { readonly text?: string }[])[0]?.text) ?? "";
      const payload = JSON.parse(text) as {
        readonly status: string;
        readonly evidenceId: string;
        readonly mergedCommitSha: string;
      };
      expect(payload.status).toBe("committed");
      committedEvidenceId = payload.evidenceId;
      committedSha = payload.mergedCommitSha;
    } finally {
      await clientA.close();
      await mcpA.shutdown();
    }

    // Target user repo MUST have zero state files written into it.
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
    expect(fs.existsSync(path.join(repoDir, ".fasc"))).toBe(false);

    // Instance B (brand-new instance sharing only stateRoot): reads back sanitized evidence.
    const appB = createApplication({ stateRoot, sandboxOptions: { managedTempRoot } });
    const loaded = await appB.getEvidence({ evidenceId: committedEvidenceId });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.value.outcome).toBe("committed");
      expect(loaded.value.mergedCommitSha).toBe(committedSha);
      const serialized = JSON.stringify(loaded.value);
      // Sanitization intent: raw target SOURCE CONTENT must never leak into evidence.
      // Export identity names are structured API metadata (the evidence already carries
      // added/removed/changed export names), and the M29 narrow-scope disclosure must name
      // uncovered exports — so the private source marker and the literal source lines are
      // the leak probes, while the disclosed export identity is asserted to be present.
      expect(serialized).not.toContain("PRIVATE_RATE_MARKER");
      expect(serialized).not.toContain("export const FLAT_FEE");
      expect(serialized).not.toContain('import { FLAT_FEE } from "./fee.ts"');
      expect(serialized).toContain("src/fee.ts::FLAT_FEE");
      expect(serialized.toLowerCase()).not.toContain(fs.realpathSync.native(repoDir).toLowerCase());
      expect(serialized.toLowerCase()).not.toContain(fs.realpathSync.native(stateRoot).toLowerCase());
    }

    // Rollback dry-run via CLI: zero repo mutation, zero new evidence.
    const dryRunRes = await execCliJson<{
      readonly dryRun: boolean;
      readonly targetCommitSha: string;
      readonly revertCommitSha: string | null;
      readonly rollbackEvidenceId: string | null;
    }>(appB, ["rollback", repoDir, "--evidence", committedEvidenceId, "--json"]);
    expect(dryRunRes.exitCode).toBe(EXIT_OK);
    expect(dryRunRes.json.dryRun).toBe(true);
    expect(dryRunRes.json.targetCommitSha).toBe(committedSha);
    expect(dryRunRes.json.revertCommitSha).toBeNull();
    expect(dryRunRes.json.rollbackEvidenceId).toBeNull();
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(committedSha);

    // Rollback apply via CLI: non-destructive git revert + new rollback evidence record.
    const applyRes = await execCliJson<{
      readonly dryRun: boolean;
      readonly revertCommitSha: string | null;
      readonly rollbackEvidenceId: string | null;
    }>(appB, ["rollback", repoDir, "--evidence", committedEvidenceId, "--apply", "--json"]);
    expect(applyRes.exitCode).toBe(EXIT_OK);
    expect(applyRes.json.dryRun).toBe(false);
    expect(applyRes.json.revertCommitSha).toBeTruthy();
    expect(applyRes.json.rollbackEvidenceId).toBeTruthy();

    // Non-destructive history check: initialSha -> committedSha -> revertCommitSha (3 commits).
    expect(Number(runGit(repoDir, ["rev-list", "--count", "HEAD"]))).toBe(3);
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(applyRes.json.revertCommitSha);
    expect(runGit(repoDir, ["rev-parse", "HEAD~2"])).toBe(initialSha);
    expect(
      fs.readFileSync(path.join(repoDir, "src/math.ts"), "utf8").replaceAll("\r\n", "\n"),
    ).toBe(originalMath.replaceAll("\r\n", "\n"));
    expect(fs.existsSync(path.join(repoDir, "src/fee.ts"))).toBe(false);

    const rollbackEvidence = await appB.getEvidence({
      evidenceId: applyRes.json.rollbackEvidenceId as string,
    });
    expect(rollbackEvidence.ok).toBe(true);
    if (rollbackEvidence.ok) {
      expect(rollbackEvidence.value.operation).toBe("rollback");
      expect(rollbackEvidence.value.outcome).toBe("committed");
      expect(rollbackEvidence.value.mergedCommitSha).toBe(applyRes.json.revertCommitSha);
      expect(rollbackEvidence.value.transformReceipt?.details["revertedEvidenceId"]).toBe(
        committedEvidenceId,
      );
    }
  }, 60_000);

  it("blocks active cross-process lock, detects SIGKILL stale_dead_pid, and triple-verified recover preserves user branches & unmanaged worktrees", async () => {
    const { outer, repoDir, managedTempRoot, stateRoot } = createTempRepo("refact-m15-recover-");
    const canonicalGitCommonDir = fs.realpathSync.native(path.join(repoDir, ".git"));
    const lockCoordinationRoot = path.join(outer, "lock-coordination");
    const lockPath = resolveRepoLockFilePath(lockCoordinationRoot, canonicalGitCommonDir);

    // Create a user-owned branch + unmanaged external worktree that MUST NEVER be touched.
    const unmanagedWorktreeDir = path.join(outer, "user-unmanaged-wt");
    runGit(repoDir, ["worktree", "add", "-b", "feature/user-work", unmanagedWorktreeDir, "HEAD"]);

    // Create crash-orphaned managed worktree + extra orphan fasc/tx branch.
    const orphanWtDir = path.join(managedTempRoot, "t_orphan_crash1");
    runGit(repoDir, ["worktree", "add", "-b", "fasc/tx/t_orphan_crash1", orphanWtDir, "HEAD"]);
    runGit(repoDir, ["branch", "fasc/tx/t_orphan_branch2", "HEAD"]);

    // Spawn a real child process holding the repository write lock.
    const childScript = `
      const fs = require("node:fs");
      const path = require("node:path");
      const lockPath = process.argv[1];
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      const now = new Date().toISOString();
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, txId: "t_orphan_crash1", startedAt: now, heartbeatAt: now }) + "\\n");
      fs.closeSync(fd);
      process.stdout.write("LOCKED\\n");
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ["-e", childScript, lockPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        if (out.includes("LOCKED")) {
          resolve();
        }
      });
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`Lock holder exited early: ${code}`)));
    });

    const app = createApplication({
      stateRoot,
      lockCoordinationRoot,
      sandboxOptions: { managedTempRoot },
    });
    try {
      const activeStatus = await app.sandboxStatus({ workspacePath: repoDir });
      expect(activeStatus.ok).toBe(true);
      if (activeStatus.ok) {
        expect(activeStatus.value.inventory.lockStatus.status).toBe("active");
        expect(activeStatus.value.inventory.lockStatus.pid).toBe(child.pid);
      }

      // Active lock blocks recover --apply with REPO_WRITE_LOCKED.
      const blockedRecover = await app.sandboxRecover({ workspacePath: repoDir, apply: true });
      expect(blockedRecover.ok).toBe(false);
      if (!blockedRecover.ok) {
        expect(blockedRecover.error.code).toBe("REPO_WRITE_LOCKED");
      }
    } finally {
      child.kill("SIGKILL");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }

    // After SIGKILL: status reports stale_dead_pid.
    const staleStatus = await execCliJson<{
      readonly inventory: {
        readonly lockStatus: { readonly status: string };
        readonly managedWorktrees: readonly { readonly worktreeRelativeHint: string }[];
        readonly managedBranches: readonly string[];
      };
    }>(app, ["sandbox", "status", repoDir, "--json"]);
    expect(staleStatus.exitCode).toBe(EXIT_OK);
    expect(staleStatus.json.inventory.lockStatus.status).toBe("stale_dead_pid");
    expect(staleStatus.json.inventory.managedWorktrees.map((w) => w.worktreeRelativeHint)).toContain(
      "t_orphan_crash1",
    );
    expect(staleStatus.json.inventory.managedBranches).toContain("fasc/tx/t_orphan_branch2");

    // Default recover (dry-run): zero deletions.
    const dryRecover = await execCliJson<{
      readonly recovery: {
        readonly dryRun: boolean;
        readonly plannedWorktrees: readonly string[];
        readonly plannedBranches: readonly string[];
        readonly plannedStaleLockRelease: boolean;
        readonly removedWorktrees: readonly string[];
        readonly suggestedManualCommands: readonly string[];
      };
    }>(app, ["sandbox", "recover", repoDir, "--json"]);
    expect(dryRecover.exitCode).toBe(EXIT_OK);
    expect(dryRecover.json.recovery.dryRun).toBe(true);
    expect(dryRecover.json.recovery.plannedStaleLockRelease).toBe(true);
    expect(dryRecover.json.recovery.plannedWorktrees).toEqual(["t_orphan_crash1"]);
    expect(dryRecover.json.recovery.removedWorktrees).toEqual([]);
    expect(dryRecover.json.recovery.suggestedManualCommands.length).toBeGreaterThan(0);
    expect(fs.existsSync(orphanWtDir)).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(true);

    // Apply recover: cleans triple-verified orphans + dead lock, preserves user branch & unmanaged worktree.
    const applyRecover = await execCliJson<{
      readonly recovery: {
        readonly dryRun: boolean;
        readonly removedWorktrees: readonly string[];
        readonly deletedBranches: readonly string[];
        readonly staleLockReleased: boolean;
        readonly prunedWorktrees: boolean;
      };
    }>(app, ["sandbox", "recover", repoDir, "--apply", "--json"]);
    expect(applyRecover.exitCode).toBe(EXIT_OK);
    expect(applyRecover.json.recovery.dryRun).toBe(false);
    expect(applyRecover.json.recovery.staleLockReleased).toBe(true);
    expect(applyRecover.json.recovery.removedWorktrees).toEqual(["t_orphan_crash1"]);
    expect([...applyRecover.json.recovery.deletedBranches].sort()).toEqual([
      "fasc/tx/t_orphan_branch2",
      "fasc/tx/t_orphan_crash1",
    ]);
    expect(applyRecover.json.recovery.prunedWorktrees).toBe(true);
    expect(fs.existsSync(orphanWtDir)).toBe(false);
    expect(fs.existsSync(lockPath)).toBe(false);

    // User branch & unmanaged worktree MUST remain 100% intact.
    expect(fs.existsSync(unmanagedWorktreeDir)).toBe(true);
    expect(runGit(repoDir, ["branch", "--list", "feature/user-work"])).toContain("feature/user-work");
    expect(runGit(repoDir, ["branch", "--list", "fasc/tx/*"])).toBe("");
  }, 60_000);

  it("enforces fail-closed rollback negative guards including automatic git revert --abort on conflict", async () => {
    const { repoDir, managedTempRoot, stateRoot } = createTempRepo("refact-m15-neg-");
    const otherRepo = createTempRepo("refact-m15-other-");
    const app = createApplication({ stateRoot, sandboxOptions: { managedTempRoot } });

    // 1. Unknown evidenceId -> EVIDENCE_NOT_FOUND
    const unknownRes = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: "evd_does_not_exist",
      apply: true,
    });
    expect(unknownRes.ok).toBe(false);
    if (!unknownRes.ok) {
      expect(unknownRes.error.code).toBe("EVIDENCE_NOT_FOUND");
    }

    // 2. Non-committed (dry_run_ready) evidence -> EVIDENCE_NOT_ROLLBACKABLE
    const originalMath = fs.readFileSync(path.join(repoDir, "src/math.ts"), "utf8");
    const dryOutcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      dryRun: true,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "edit_hunks",
            path: "src/math.ts",
            expectedBeforeFingerprint: computeContentFingerprint(originalMath),
            hunks: [{ oldText: "const fee = 5;", newText: "const fee = 5;\n  // note" }],
          },
        ],
      },
    });
    expect(dryOutcome.status).toBe("dry_run_ready");
    const notCommittedRes = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: dryOutcome.evidenceId,
      apply: true,
    });
    expect(notCommittedRes.ok).toBe(false);
    if (!notCommittedRes.ok) {
      expect(notCommittedRes.error.code).toBe("EVIDENCE_NOT_ROLLBACKABLE");
    }

    // Commit a real refactor so we can test workspace mismatch, dirty tree, detached HEAD, non-ancestor, and conflict.
    const committed = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "edit_hunks",
            path: "src/math.ts",
            expectedBeforeFingerprint: computeContentFingerprint(originalMath),
            hunks: [{ oldText: "const fee = 5;\n  return price + fee;", newText: "const baseFee = 5;\n  return price + baseFee;" }],
          },
        ],
      },
      executionAuthorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "m15-neg-test",
      },
    });
    expect(committed.status).toBe("committed");

    // 3. Workspace mismatch -> WORKSPACE_MISMATCH
    const mismatchRes = await app.safeRollback({
      workspacePath: otherRepo.repoDir,
      evidenceId: committed.evidenceId,
      apply: true,
    });
    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) {
      expect(mismatchRes.error.code).toBe("WORKSPACE_MISMATCH");
    }

    // 4. Dirty working tree -> DIRTY_WORKSPACE
    fs.writeFileSync(path.join(repoDir, "untracked.tmp"), "dirty", "utf8");
    const dirtyRes = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: committed.evidenceId,
      apply: true,
    });
    expect(dirtyRes.ok).toBe(false);
    if (!dirtyRes.ok) {
      expect(dirtyRes.error.code).toBe("DIRTY_WORKSPACE");
    }
    fs.unlinkSync(path.join(repoDir, "untracked.tmp"));

    // 5. Detached HEAD -> DETACHED_HEAD_UNSUPPORTED
    const currentBranch = runGit(repoDir, ["symbolic-ref", "--short", "HEAD"]);
    runGit(repoDir, ["checkout", "--detach", "HEAD"]);
    const detachedRes = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: committed.evidenceId,
      apply: true,
    });
    expect(detachedRes.ok).toBe(false);
    if (!detachedRes.ok) {
      expect(detachedRes.error.code).toBe("DETACHED_HEAD_UNSUPPORTED");
    }
    runGit(repoDir, ["checkout", currentBranch]);

    // 6. mergedCommitSha not in current branch history -> COMMIT_NOT_IN_HISTORY
    runGit(repoDir, ["checkout", "-b", "other-history", "HEAD~1"]);
    const notAncestorRes = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: committed.evidenceId,
      apply: true,
    });
    expect(notAncestorRes.ok).toBe(false);
    if (!notAncestorRes.ok) {
      expect(notAncestorRes.error.code).toBe("COMMIT_NOT_IN_HISTORY");
    }
    runGit(repoDir, ["checkout", currentBranch]);

    // 7. Revert conflict -> REVERT_CONFLICT + automatic git revert --abort keeps main repo clean!
    fs.writeFileSync(
      path.join(repoDir, "src/math.ts"),
      [
        "export function computeTotal(price: number): number {",
        "  const dynamicFee = 5;",
        "  return price + dynamicFee;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
    runGit(repoDir, ["add", "src/math.ts"]);
    runGit(repoDir, ["commit", "-m", "feat: conflicting follow-up edit"]);

    const conflictCli = await execCliJson<{
      readonly ok: boolean;
      readonly error: { readonly code: string };
    }>(app, ["rollback", repoDir, "--evidence", committed.evidenceId, "--apply", "--json"]);
    expect(conflictCli.exitCode).toBe(EXIT_OPERATIONAL_ERROR);
    expect(conflictCli.json.ok).toBe(false);
    expect(conflictCli.json.error.code).toBe("REVERT_CONFLICT");
    // Working tree MUST be 100% clean after automatic revert --abort!
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
  }, 60_000);
});
