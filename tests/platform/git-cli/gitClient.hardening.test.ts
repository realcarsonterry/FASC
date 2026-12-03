import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGitClient } from "../../../src/platform/git-cli/gitClient.js";
import {
  parseSubmoduleStatus,
  parseWorktreeListPorcelainZ,
} from "../../../src/platform/git-cli/gitParsers.js";
import { runProcess } from "../../../src/platform/process/runProcess.js";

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

async function initRepo(dir: string): Promise<string> {
  await runGit(dir, ["init", "-b", "main"]);
  await runGit(dir, ["config", "user.name", "Refact Test"]);
  await runGit(dir, ["config", "user.email", "refact-test@example.com"]);
  await runGit(dir, ["config", "core.autocrlf", "false"]);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "keep.ts"), "export const keep = 1;\n", "utf8");
  fs.writeFileSync(path.join(dir, "src", "removeMe.ts"), "export const old = 1;\n", "utf8");
  await runGit(dir, ["add", "src/keep.ts", "src/removeMe.ts"]);
  await runGit(dir, ["commit", "--no-verify", "-m", "chore: initial"]);
  return runGit(dir, ["rev-parse", "HEAD"]);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("platform/git-cli hardening", () => {
  it("commits successfully with signed=false even when commit.gpgsign=true and gpg.program is invalid", async () => {
    const repoDir = createTempDir("refact-gpg-");
    await initRepo(repoDir);
    await runGit(repoDir, ["config", "commit.gpgsign", "true"]);
    await runGit(repoDir, ["config", "tag.gpgsign", "true"]);
    await runGit(repoDir, ["config", "gpg.program", "nonexistent-gpg-binary-for-test"]);

    fs.writeFileSync(path.join(repoDir, "src", "keep.ts"), "export const keep = 2;\n", "utf8");
    const git = createGitClient();
    const staged = await git.stagePaths({ cwd: repoDir, relativePaths: ["src/keep.ts"] });
    expect(staged.ok).toBe(true);

    const committed = await git.commit({ cwd: repoDir, message: "refactor: update keep" });
    expect(committed.ok).toBe(true);
    if (committed.ok) {
      expect(committed.value.signed).toBe(false);
      expect(committed.value.sha.length).toBeGreaterThanOrEqual(7);
    }
  });

  it("stages explicitly deleted tracked files along with new and modified files", async () => {
    const repoDir = createTempDir("refact-stage-del-");
    await initRepo(repoDir);

    fs.unlinkSync(path.join(repoDir, "src", "removeMe.ts"));
    fs.writeFileSync(path.join(repoDir, "src", "keep.ts"), "export const keep = 99;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "added.ts"), "export const added = true;\n", "utf8");
    // Unrelated untracked file must NOT be staged
    fs.writeFileSync(path.join(repoDir, "scratch.txt"), "do not stage\n", "utf8");

    const git = createGitClient();
    const staged = await git.stagePaths({
      cwd: repoDir,
      relativePaths: ["src/removeMe.ts", "src/keep.ts", "src/added.ts"],
    });
    expect(staged.ok).toBe(true);

    const committed = await git.commit({ cwd: repoDir, message: "refactor: delete + modify + add" });
    expect(committed.ok).toBe(true);

    const remainingStatus = await git.getStatus(repoDir);
    expect(remainingStatus.ok).toBe(true);
    if (remainingStatus.ok) {
      expect(remainingStatus.value.map((e) => e.path)).toEqual(["scratch.txt"]);
    }
  });

  it("lists worktrees accurately when paths contain spaces and Chinese characters", async () => {
    const baseDir = createTempDir("refact-wt-测试 空间-");
    const repoDir = path.join(baseDir, "主仓 repo");
    const wtDir = path.join(baseDir, "工作树 副本");
    fs.mkdirSync(repoDir, { recursive: true });
    const headSha = await initRepo(repoDir);

    const git = createGitClient();
    const added = await git.addWorktree({
      cwd: repoDir,
      worktreePath: wtDir,
      branchName: "refact-mcp/tx/test_unicode",
      startPoint: headSha,
    });
    expect(added.ok).toBe(true);

    const listed = await git.listWorktrees(repoDir);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      const canonicalize = (target: string): string => {
        const real = fs.realpathSync.native(path.resolve(target));
        return process.platform === "win32" ? real.toLowerCase() : real;
      };
      const normalizedPaths = listed.value.map((r) => canonicalize(r.path));
      expect(normalizedPaths).toContain(canonicalize(wtDir));
    }

    const removed = await git.removeWorktree({ cwd: repoDir, worktreePath: wtDir, force: true });
    expect(removed.ok).toBe(true);
  });

  it("parses porcelain -z worktree stanzas and submodule status lines", () => {
    const zOutput = [
      "worktree /tmp/测试 路径/wt1",
      "HEAD 1111111111111111111111111111111111111111",
      "branch refs/heads/main",
      "",
      "worktree /tmp/other\nline/wt2",
      "HEAD 2222222222222222222222222222222222222222",
      "detached",
      "",
    ].join("\0");
    const wts = parseWorktreeListPorcelainZ(zOutput);
    expect(wts).toHaveLength(2);
    expect(wts[0]?.path).toBe("/tmp/测试 路径/wt1");
    expect(wts[0]?.branch).toBe("main");
    expect(wts[1]?.path).toBe("/tmp/other\nline/wt2");
    expect(wts[1]?.detached).toBe(true);

    const subOutput = [
      " 0123456789abcdef0123456789abcdef01234567 libs/clean-sub (v1.0.0)",
      "+fedcba9876543210fedcba9876543210fedcba98 libs/dirty sub (heads/main)",
      "-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa libs/uninit",
      "Ubbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb libs/conflicted",
    ].join("\n");
    expect(parseSubmoduleStatus(subOutput)).toEqual([
      { path: "libs/clean-sub", state: "clean" },
      { path: "libs/dirty sub", state: "modified" },
      { path: "libs/uninit", state: "uninitialized" },
      { path: "libs/conflicted", state: "conflict" },
    ]);
  });
});
