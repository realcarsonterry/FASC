import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSandboxManager } from "../../../src/modules/sandbox/public.js";
import {
  MANAGED_WORKTREE_DIR_PREFIX,
  allocateManagedWorktreePath,
  generateTransactionId,
  isPathInsideManagedTempRoot,
  safeRemoveManagedWorktreeDir,
} from "../../../src/modules/sandbox/managedTempRoot.js";
import { createSandboxManagerWithGitClient } from "../../../src/modules/sandbox/sandboxManager.js";
import { createGitClient } from "../../../src/platform/git-cli/gitClient.js";
import type { GitClient } from "../../../src/platform/git-cli/types.js";
import { runProcess } from "../../../src/platform/process/runProcess.js";
import { ok } from "../../../src/shared/result.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({
    command: "git",
    args,
    cwd,
    envOverrides: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });
  if (!result.ok || result.value.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.ok ? result.value.stderr : result.error.message}`,
    );
  }
  return result.value.stdout.trim();
}

async function initSimpleRepo(dir: string): Promise<void> {
  await runGit(dir, ["init", "-b", "main"]);
  await runGit(dir, ["config", "user.name", "Refact Test"]);
  await runGit(dir, ["config", "user.email", "refact-test@example.com"]);
  await runGit(dir, ["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(dir, "index.ts"), "export const v = 1;\n", "utf8");
  await runGit(dir, ["add", "index.ts"]);
  await runGit(dir, ["commit", "--no-verify", "-m", "chore: init"]);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("modules/sandbox M11 hardening (managedTempRoot, submodules, monorepo deps)", () => {
  it("uses short t_ transaction prefixes while strictly enforcing managedTempRoot ownership boundaries", async () => {
    const managedRoot = fs.realpathSync.native(createTempDir("rmcp-test-"));
    const outsideDir = createTempDir("rmcp-outside-");

    const txId = generateTransactionId();
    expect(txId.startsWith(MANAGED_WORKTREE_DIR_PREFIX)).toBe(true);
    expect(MANAGED_WORKTREE_DIR_PREFIX).toBe("t_");

    const allocated = allocateManagedWorktreePath(managedRoot, txId);
    expect(allocated.ok).toBe(true);
    if (!allocated.ok) {
      return;
    }
    expect(isPathInsideManagedTempRoot(managedRoot, allocated.value.worktreePath)).toBe(true);

    // Rejects wrong prefix inside managed root, root itself, traversal, and outside paths
    expect(isPathInsideManagedTempRoot(managedRoot, path.join(managedRoot, "tx_legacy"))).toBe(false);
    expect(isPathInsideManagedTempRoot(managedRoot, path.join(managedRoot, "other"))).toBe(false);
    expect(isPathInsideManagedTempRoot(managedRoot, managedRoot)).toBe(false);
    expect(isPathInsideManagedTempRoot(managedRoot, outsideDir)).toBe(false);

    const refused = await safeRemoveManagedWorktreeDir(managedRoot, outsideDir);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe("MANAGED_TEMP_BOUNDARY_VIOLATION");
    }
    expect(fs.existsSync(outsideDir)).toBe(true);
  });

  it("fails closed with DIRTY_SUBMODULE when any submodule is uninitialized, modified, or conflicted", async () => {
    const repoDir = createTempDir("rmcp-sub-repo-");
    const managedTempRoot = createTempDir("rmcp-sub-wt-");
    await initSimpleRepo(repoDir);

    const realGit = createGitClient();
    const uninitSubGit: GitClient = {
      ...realGit,
      listSubmodules: async () => ok([{ path: "libs/uninit-sub", state: "uninitialized" }]),
    };

    const manager = createSandboxManagerWithGitClient(uninitSubGit, { managedTempRoot });
    const began = await manager.begin({ workspacePath: repoDir });
    expect(began.ok).toBe(false);
    if (!began.ok) {
      expect(began.error.code).toBe("DIRTY_SUBMODULE");
      if (began.error.code === "DIRTY_SUBMODULE") {
        expect(began.error.submodulePaths).toEqual(["libs/uninit-sub"]);
      }
    }
  });

  it("discovers real uninitialized/modified Git submodules and blocks with DIRTY_SUBMODULE", async () => {
    const outer = createTempDir("rmcp-real-sub-");
    const subSource = path.join(outer, "sub-origin");
    const mainRepo = path.join(outer, "main-repo");
    const managedTempRoot = path.join(outer, "wt-root");
    fs.mkdirSync(subSource, { recursive: true });
    fs.mkdirSync(mainRepo, { recursive: true });
    fs.mkdirSync(managedTempRoot, { recursive: true });

    await initSimpleRepo(subSource);
    const subSha = await runGit(subSource, ["rev-parse", "HEAD"]);
    await initSimpleRepo(mainRepo);

    // Register a real Git submodule gitlink (mode 160000) + .gitmodules without initializing it
    const normalizedSubUrl = subSource.replaceAll("\\", "/");
    fs.writeFileSync(
      path.join(mainRepo, ".gitmodules"),
      `[submodule "vendor/sub"]\n\tpath = vendor/sub\n\turl = ${normalizedSubUrl}\n`,
      "utf8",
    );
    fs.mkdirSync(path.join(mainRepo, "vendor", "sub"), { recursive: true });
    await runGit(mainRepo, ["add", ".gitmodules"]);
    await runGit(mainRepo, ["update-index", "--add", "--cacheinfo", `160000,${subSha},vendor/sub`]);
    await runGit(mainRepo, ["commit", "--no-verify", "-m", "chore: register submodule gitlink"]);

    const manager = createSandboxManager({ managedTempRoot });
    const began = await manager.begin({ workspacePath: mainRepo });
    expect(began.ok).toBe(false);
    if (!began.ok) {
      expect(began.error.code).toBe("DIRTY_SUBMODULE");
      if (began.error.code === "DIRTY_SUBMODULE") {
        expect(began.error.submodulePaths).toContain("vendor/sub");
      }
    }
  });

  it("collects main repo and monorepo ancestor node_modules in readonlyDependencyLookupRoots", async () => {
    const monorepoRoot = createTempDir("rmcp-monorepo-");
    const managedTempRoot = createTempDir("rmcp-monorepo-wt-");
    const pkgRepo = path.join(monorepoRoot, "packages", "app");
    fs.mkdirSync(path.join(monorepoRoot, "node_modules", "@types"), { recursive: true });
    fs.writeFileSync(
      path.join(monorepoRoot, "package.json"),
      JSON.stringify({ name: "root-mono", private: true }),
      "utf8",
    );
    fs.mkdirSync(pkgRepo, { recursive: true });
    await initSimpleRepo(pkgRepo);
    fs.writeFileSync(path.join(pkgRepo, ".gitignore"), "node_modules/\n", "utf8");
    await runGit(pkgRepo, ["add", ".gitignore"]);
    await runGit(pkgRepo, ["commit", "--no-verify", "-m", "chore: ignore node_modules"]);
    fs.mkdirSync(path.join(pkgRepo, "node_modules"), { recursive: true });

    const manager = createSandboxManager({ managedTempRoot });
    const began = await manager.begin({
      workspacePath: pkgRepo,
      dependencyStrategy: { kind: "node-path-readonly", includeTypeRoots: true },
    });
    expect(began.ok).toBe(true);
    if (!began.ok) {
      return;
    }

    const tx = began.value;
    expect(tx.dependencyContext.readonlyDependencyLookupRoots).toHaveLength(2);
    expect(tx.dependencyContext.tsTypeRoots).toHaveLength(1);
    expect(
      tx.dependencyContext.limitations.some((l) => l.includes("explicit-install")),
    ).toBe(true);
    await tx.rollback();
  });
});
