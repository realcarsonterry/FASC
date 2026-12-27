import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSandboxManager } from "../../../src/modules/sandbox/public.js";
import { createSandboxManagerWithGitClient } from "../../../src/modules/sandbox/sandboxManager.js";
import { createGitClient } from "../../../src/platform/git-cli/gitClient.js";
import type { GitClient } from "../../../src/platform/git-cli/types.js";
import { runProcess } from "../../../src/platform/process/runProcess.js";
import { err } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mustWorkspacePath(raw: string): WorkspacePath {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test workspace path: ${raw}`);
  }
  return parsed.value;
}

async function runGitInRepo(repoDir: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({
    command: "git",
    args,
    cwd: repoDir,
    envOverrides: {
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
    },
  });
  if (!result.ok || result.value.exitCode !== 0) {
    throw new Error(
      `Test git command failed (git ${args.join(" ")}): ${
        result.ok ? result.value.stderr : result.error.message
      }`,
    );
  }
  return result.value.stdout.trim();
}

async function createTempGitRepo(): Promise<{
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
  readonly defaultBranch: string;
}> {
  const repoDir = createTempDir("fasc-git-repo-");
  const managedTempRoot = createTempDir("fasc-wt-root-");

  await runGitInRepo(repoDir, ["init", "-b", "main"]);
  await runGitInRepo(repoDir, ["config", "user.name", "Refact Test"]);
  await runGitInRepo(repoDir, ["config", "user.email", "refact-test@example.com"]);
  await runGitInRepo(repoDir, ["config", "core.autocrlf", "false"]);

  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "src", "index.ts"), "export const version = 1;\n", "utf8");
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Temp Repo\n", "utf8");

  await runGitInRepo(repoDir, ["add", "src/index.ts", "README.md"]);
  await runGitInRepo(repoDir, ["commit", "--no-verify", "-m", "chore: initial commit"]);

  const initialSha = await runGitInRepo(repoDir, ["rev-parse", "HEAD"]);
  return { repoDir, managedTempRoot, initialSha, defaultBranch: "main" };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("modules/sandbox integration (temporary real Git repos)", () => {
  it("rejects non-Git directories, detached HEAD, and dirty workspaces (including untracked files)", async () => {
    const nonGitDir = createTempDir("fasc-non-git-");
    const managedTempRoot = createTempDir("fasc-wt-root-");
    const manager = createSandboxManager({ managedTempRoot });

    const nonGitResult = await manager.begin({ workspacePath: nonGitDir });
    expect(nonGitResult.ok).toBe(false);
    if (!nonGitResult.ok) {
      expect(nonGitResult.error.code).toBe("NOT_A_GIT_REPOSITORY");
    }

    const repo = await createTempGitRepo();
    const repoManager = createSandboxManager({ managedTempRoot: repo.managedTempRoot });

    // Untracked file makes workspace dirty
    const untrackedPath = path.join(repo.repoDir, "untracked.txt");
    fs.writeFileSync(untrackedPath, "scratch\n", "utf8");

    const dirtyUntracked = await repoManager.begin({ workspacePath: repo.repoDir });
    expect(dirtyUntracked.ok).toBe(false);
    if (!dirtyUntracked.ok) {
      expect(dirtyUntracked.error.code).toBe("DIRTY_WORKSPACE");
      if (dirtyUntracked.error.code === "DIRTY_WORKSPACE") {
        expect(dirtyUntracked.error.dirtyPaths).toContain("untracked.txt");
      }
    }
    // Untracked file must still exist untouched (never auto-cleaned)
    expect(fs.existsSync(untrackedPath)).toBe(true);
    fs.unlinkSync(untrackedPath);

    // Detached HEAD must be rejected
    await runGitInRepo(repo.repoDir, ["checkout", "--detach", repo.initialSha]);
    const detachedResult = await repoManager.begin({ workspacePath: repo.repoDir });
    expect(detachedResult.ok).toBe(false);
    if (!detachedResult.ok) {
      expect(detachedResult.error.code).toBe("DETACHED_HEAD_UNSUPPORTED");
    }
  });

  it("isolates edits inside worktree and supports idempotent rollback with zero residue", async () => {
    const repo = await createTempGitRepo();
    const manager = createSandboxManager({ managedTempRoot: repo.managedTempRoot });

    const beginResult = await manager.begin({ workspacePath: repo.repoDir });
    expect(beginResult.ok).toBe(true);
    if (!beginResult.ok) {
      return;
    }
    const tx = beginResult.value;
    expect(tx.getState().status).toBe("prepared");

    tx.markExecuting();
    fs.writeFileSync(
      path.join(tx.worktreePath, "src", "index.ts"),
      "export const version = 2;\n",
      "utf8",
    );

    // Main repo remains completely untouched
    expect(fs.readFileSync(path.join(repo.repoDir, "src", "index.ts"), "utf8")).toBe(
      "export const version = 1;\n",
    );

    // First rollback
    const firstRollback = await tx.rollback();
    expect(firstRollback.ok).toBe(true);
    if (firstRollback.ok) {
      expect(firstRollback.value.status).toBe("rolled_back");
    }

    // Second rollback is strictly idempotent
    const secondRollback = await tx.rollback();
    expect(secondRollback.ok).toBe(true);
    if (secondRollback.ok) {
      expect(secondRollback.value.status).toBe("rolled_back");
    }

    // Worktree directory and temp branch are completely gone, main repo HEAD unchanged
    expect(fs.existsSync(tx.worktreePath)).toBe(false);
    const currentSha = await runGitInRepo(repo.repoDir, ["rev-parse", "HEAD"]);
    expect(currentSha).toBe(repo.initialSha);
    const branches = await runGitInRepo(repo.repoDir, ["branch", "--list", "fasc/tx/*"]);
    expect(branches).toBe("");
  });

  it("stages only explicit paths, guards against main-repo dirtiness, and fast-forward merges", async () => {
    const repo = await createTempGitRepo();
    const manager = createSandboxManager({ managedTempRoot: repo.managedTempRoot });

    const beginResult = await manager.begin({ workspacePath: repo.repoDir });
    expect(beginResult.ok).toBe(true);
    if (!beginResult.ok) {
      return;
    }
    const tx = beginResult.value;
    tx.markExecuting();

    fs.writeFileSync(
      path.join(tx.worktreePath, "src", "index.ts"),
      "export const version = 2;\n",
      "utf8",
    );
    // Unrequested file in worktree must NOT be committed when not listed in stagedPaths
    fs.writeFileSync(path.join(tx.worktreePath, "scratch-ignored.txt"), "do not commit\n", "utf8");
    tx.markVerified();

    // If main repo becomes dirty mid-transaction, commit must fail closed without merging
    const mainDirtyFile = path.join(repo.repoDir, "mid-tx-edit.txt");
    fs.writeFileSync(mainDirtyFile, "dirty\n", "utf8");
    const blockedCommit = await tx.commit({
      stagedPaths: [mustWorkspacePath("src/index.ts")],
      commitMessage: "refactor: bump version to 2",
    });
    expect(blockedCommit.ok).toBe(false);
    if (!blockedCommit.ok) {
      expect(blockedCommit.error.code).toBe("DIRTY_WORKSPACE");
    }
    expect(tx.getState().status).toBe("verified");
    fs.unlinkSync(mainDirtyFile);

    // Clean main repo -> commit succeeds with ff-only merge
    const commitResult = await tx.commit({
      stagedPaths: [mustWorkspacePath("src/index.ts")],
      commitMessage: "refactor: bump version to 2",
    });
    expect(commitResult.ok).toBe(true);
    if (!commitResult.ok) {
      return;
    }
    expect(commitResult.value.kind).toBe("committed");
    if (commitResult.value.kind !== "committed") {
      return;
    }

    const headSha = await runGitInRepo(repo.repoDir, ["rev-parse", "HEAD"]);
    expect(headSha).not.toBe(repo.initialSha);
    expect(headSha).toBe(commitResult.value.state.mergedCommitSha);
    expect(fs.readFileSync(path.join(repo.repoDir, "src", "index.ts"), "utf8")).toBe(
      "export const version = 2;\n",
    );
    // Unstaged scratch file was NOT included in the merged commit
    expect(fs.existsSync(path.join(repo.repoDir, "scratch-ignored.txt"))).toBe(false);
    expect(fs.existsSync(tx.worktreePath)).toBe(false);
    const branches = await runGitInRepo(repo.repoDir, ["branch", "--list", "fasc/tx/*"]);
    expect(branches).toBe("");
  });

  it("returns merge_conflict when main branch HEAD advances externally during transaction", async () => {
    const repo = await createTempGitRepo();
    const manager = createSandboxManager({ managedTempRoot: repo.managedTempRoot });

    const beginResult = await manager.begin({ workspacePath: repo.repoDir });
    expect(beginResult.ok).toBe(true);
    if (!beginResult.ok) {
      return;
    }
    const tx = beginResult.value;
    tx.markExecuting();
    fs.writeFileSync(
      path.join(tx.worktreePath, "src", "index.ts"),
      "export const version = 99;\n",
      "utf8",
    );
    tx.markVerified();

    // External process advances main branch HEAD
    fs.writeFileSync(path.join(repo.repoDir, "README.md"), "# Advanced externally\n", "utf8");
    await runGitInRepo(repo.repoDir, ["add", "README.md"]);
    await runGitInRepo(repo.repoDir, ["commit", "--no-verify", "-m", "feat: external advance"]);
    const externalSha = await runGitInRepo(repo.repoDir, ["rev-parse", "HEAD"]);

    const commitResult = await tx.commit({
      stagedPaths: [mustWorkspacePath("src/index.ts")],
      commitMessage: "refactor: conflicting worktree change",
    });
    expect(commitResult.ok).toBe(true);
    if (!commitResult.ok) {
      return;
    }
    expect(commitResult.value.kind).toBe("merge_conflict");
    if (commitResult.value.kind === "merge_conflict") {
      expect(commitResult.value.state.observedHeadSha).toBe(externalSha);
      expect(commitResult.value.state.baseSha).toBe(repo.initialSha);
    }

    // Main branch history was NOT overwritten or rebased
    expect(await runGitInRepo(repo.repoDir, ["rev-parse", "HEAD"])).toBe(externalSha);

    // Explicit rollback cleans up the conflicted worktree and releases the lock
    const rollbackResult = await tx.rollback();
    expect(rollbackResult.ok).toBe(true);
    expect(fs.existsSync(tx.worktreePath)).toBe(false);
  });

  it("returns committed_with_cleanup_pending when post-merge cleanup fails without misreporting rolled_back", async () => {
    const repo = await createTempGitRepo();
    const realGit = createGitClient();
    const failingCleanupGit: GitClient = {
      ...realGit,
      removeWorktree: async () =>
        err({
          code: "GIT_COMMAND_FAILED",
          message: "Simulated locked worktree directory during cleanup.",
        }),
    };

    const manager = createSandboxManagerWithGitClient(failingCleanupGit, {
      managedTempRoot: repo.managedTempRoot,
    });

    const beginResult = await manager.begin({ workspacePath: repo.repoDir });
    expect(beginResult.ok).toBe(true);
    if (!beginResult.ok) {
      return;
    }
    const tx = beginResult.value;
    tx.markExecuting();
    fs.writeFileSync(
      path.join(tx.worktreePath, "src", "index.ts"),
      "export const version = 3;\n",
      "utf8",
    );
    tx.markVerified();

    const commitResult = await tx.commit({
      stagedPaths: [mustWorkspacePath("src/index.ts")],
      commitMessage: "refactor: version 3 with cleanup failure",
    });

    expect(commitResult.ok).toBe(true);
    if (!commitResult.ok) {
      return;
    }
    expect(commitResult.value.kind).toBe("committed_with_cleanup_pending");
    if (commitResult.value.kind === "committed_with_cleanup_pending") {
      const { state } = commitResult.value;
      expect(state.cleanupErrors.length).toBeGreaterThan(0);
      expect(state.manualRecovery.tempBranch).toBe(tx.tempBranch);
      // Suggested recovery commands must not leak host absolute paths
      for (const cmd of state.manualRecovery.suggestedCommands) {
        expect(cmd).not.toContain(repo.managedTempRoot);
        expect(cmd).not.toContain(repo.repoDir);
      }

      // Main repo genuinely has the merged commit
      const mainHead = await runGitInRepo(repo.repoDir, ["rev-parse", "HEAD"]);
      expect(mainHead).toBe(state.mergedCommitSha);
    }

    // Calling rollback after committed_with_cleanup_pending must NOT report rolled_back
    const rollbackAfterCommit = await tx.rollback();
    expect(rollbackAfterCommit.ok).toBe(false);
    if (!rollbackAfterCommit.ok) {
      expect(rollbackAfterCommit.error.code).toBe("INVALID_TRANSACTION_STATE");
    }

    // Read-only inventory lists the leftover worktree and branch without deleting them
    const inventory = await manager.inventoryStaleResources(repo.repoDir);
    expect(inventory.ok).toBe(true);
    if (inventory.ok) {
      expect(inventory.value.managedWorktrees.some((wt) => wt.branch === tx.tempBranch)).toBe(true);
      expect(inventory.value.managedBranches).toContain(tx.tempBranch);
    }
    expect(fs.existsSync(tx.worktreePath)).toBe(true);

    // Clean up real worktree so afterEach temp dir deletion succeeds cleanly on Windows
    await realGit.removeWorktree({ cwd: repo.repoDir, worktreePath: tx.worktreePath, force: true });
    await realGit.deleteBranch({ cwd: repo.repoDir, branchName: tx.tempBranch, force: true });
  });

  it("enforces exclusive repo write lock on concurrent begins and releases lock on exceptions", async () => {
    const repo = await createTempGitRepo();
    const manager = createSandboxManager({ managedTempRoot: repo.managedTempRoot });

    const [first, second] = await Promise.all([
      manager.begin({ workspacePath: repo.repoDir }),
      manager.begin({ workspacePath: repo.repoDir }),
    ]);

    const results = [first, second];
    const successes = results.filter((entry) => entry.ok);
    const failures = results.filter((entry) => !entry.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    if (failures[0] !== undefined && !failures[0].ok) {
      expect(failures[0].error.code).toBe("REPO_WRITE_LOCKED");
    }

    // Release active transaction lock via rollback
    if (successes[0] !== undefined && successes[0].ok) {
      await successes[0].value.rollback();
    }

    // Simulate unexpected exception thrown inside addWorktree -> lock must still be released
    const realGit = createGitClient();
    let throwOnce = true;
    const flakyGit: GitClient = {
      ...realGit,
      addWorktree: async (params) => {
        if (throwOnce) {
          throwOnce = false;
          throw new Error("Simulated unexpected failure during worktree add");
        }
        return realGit.addWorktree(params);
      },
    };
    const flakyManager = createSandboxManagerWithGitClient(flakyGit, {
      managedTempRoot: repo.managedTempRoot,
    });

    await expect(flakyManager.begin({ workspacePath: repo.repoDir })).rejects.toThrow(
      "Simulated unexpected failure during worktree add",
    );

    // Lock was released despite exception -> subsequent begin succeeds immediately
    const recovered = await flakyManager.begin({ workspacePath: repo.repoDir });
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      await recovered.value.rollback();
    }
  });

  it("resolves node-path-readonly without creating symlinks in worktree and fails closed if absent", async () => {
    const repo = await createTempGitRepo();
    const manager = createSandboxManager({ managedTempRoot: repo.managedTempRoot });

    // Without node_modules -> fails closed
    const missingModules = await manager.begin({
      workspacePath: repo.repoDir,
      dependencyStrategy: { kind: "node-path-readonly" },
    });
    expect(missingModules.ok).toBe(false);
    if (!missingModules.ok) {
      expect(missingModules.error.code).toBe("DEPENDENCY_RESOLUTION_UNAVAILABLE");
    }

    // Create gitignored node_modules/@types in main repo
    fs.writeFileSync(path.join(repo.repoDir, ".gitignore"), "node_modules/\n", "utf8");
    await runGitInRepo(repo.repoDir, ["add", ".gitignore"]);
    await runGitInRepo(repo.repoDir, ["commit", "--no-verify", "-m", "chore: ignore node_modules"]);
    fs.mkdirSync(path.join(repo.repoDir, "node_modules", "@types"), { recursive: true });

    const withReadonly = await manager.begin({
      workspacePath: repo.repoDir,
      dependencyStrategy: { kind: "node-path-readonly", includeTypeRoots: true },
    });
    expect(withReadonly.ok).toBe(true);
    if (!withReadonly.ok) {
      return;
    }
    const tx = withReadonly.value;
    expect(tx.dependencyContext.strategyKind).toBe("node-path-readonly");
    expect(tx.dependencyContext.envOverrides["NODE_PATH"]).toBeDefined();
    expect(tx.dependencyContext.tsTypeRoots).toHaveLength(1);
    // Crucial safety invariant: NO symlink or directory created for node_modules inside worktree
    expect(fs.existsSync(path.join(tx.worktreePath, "node_modules"))).toBe(false);

    await tx.rollback();
  });
});

// A verified composite must never merge an index that diverges from its measured change set.
describe("measured commit binding", () => {
  it("binds creates and deletes to the recorded Git tree", async () => {
    const repo = await createTempGitRepo();
    const manager = createSandboxManager({ managedTempRoot: repo.managedTempRoot });
    const begun = await manager.begin({ workspacePath: repo.repoDir });
    if (!begun.ok) throw new Error(begun.error.message);
    const tx = begun.value;
    tx.markExecuting();
    const removed = mustWorkspacePath("src/index.ts");
    const added = mustWorkspacePath("src/new file.ts");
    const next = "export const version = 2;\n";
    fs.unlinkSync(path.join(tx.worktreePath, removed));
    fs.writeFileSync(path.join(tx.worktreePath, added), next);
    tx.markVerified();
    const result = await tx.commit({
      stagedPaths: [added, removed],
      measuredFiles: [
        { path: removed, beforeFingerprint: computeContentFingerprint("export const version = 1;\n"), afterFingerprint: null },
        { path: added, beforeFingerprint: null, afterFingerprint: computeContentFingerprint(next) },
      ],
      commitMessage: "change entry",
    });
    if (!result.ok) await tx.rollback();
    expect(result).toMatchObject({ ok: true, value: { kind: "committed" } });
    expect(fs.existsSync(path.join(repo.repoDir, removed))).toBe(false);
    expect(fs.readFileSync(path.join(repo.repoDir, added), "utf8")).toBe(next);
  });

  it.each(["extra", "changed", "after-stage", "ok"] as const)(
    "compares the staged paths, blobs and committed tree (%s)", async scenario => {
      const repo = await createTempGitRepo();
      const git = createGitClient();
      const manager = createSandboxManagerWithGitClient({
        ...git,
        async commit(input) {
          if (scenario === "after-stage") {
            fs.writeFileSync(path.join(input.cwd, "README.md"), "unexpected");
            await runGitInRepo(input.cwd, ["add", "README.md"]);
          }
          return git.commit(input);
        },
      }, { managedTempRoot: repo.managedTempRoot });
      const begun = await manager.begin({ workspacePath: repo.repoDir });
      if (!begun.ok) throw new Error(begun.error.message);
      const tx = begun.value;
      tx.markExecuting();
      const file = mustWorkspacePath("src/index.ts");
      const next = "export const version = 2;\n";
      fs.writeFileSync(path.join(tx.worktreePath, file), scenario === "changed" ? "drift" : next);
      if (scenario === "extra") {
        fs.writeFileSync(path.join(tx.worktreePath, "README.md"), "unexpected");
        await runGitInRepo(tx.worktreePath, ["add", "README.md"]);
      }
      tx.markVerified();
      const result = await tx.commit({
        stagedPaths: [file], commitMessage: "change measured file",
        measuredFiles: [{ path: file,
          beforeFingerprint: computeContentFingerprint("export const version = 1;\n"),
          afterFingerprint: computeContentFingerprint(next) }],
      });
      if (scenario === "ok") {
        expect(result).toMatchObject({ ok:true, value:{ kind:"committed" } });
        expect(fs.readFileSync(path.join(repo.repoDir,file),"utf8")).toBe(next);
      } else {
        if (!result.ok) expect((await tx.rollback()).ok).toBe(true);
        expect(result).toMatchObject({ok:false,error:{code:"VERIFIED_CANDIDATE_MISMATCH"}});
        expect(await runGitInRepo(repo.repoDir, ["rev-parse","HEAD"])).toBe(repo.initialSha);
      }
      const trees = await runGitInRepo(repo.repoDir, ["worktree", "list", "--porcelain"]);
      expect(trees.match(/^worktree /gm)).toHaveLength(1);
    },
  );
});
