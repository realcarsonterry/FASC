import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createInMemoryRepoWriteLock } from "../../../src/modules/sandbox/public.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import {
  LOCK_COORDINATION_DIR_ENV_VAR,
  STATE_DIR_ENV_VAR,
  resolveRepoLockFilePath,
} from "../../../src/platform/storage/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../..");
const DIST_CREATE_APP_URL = pathToFileURL(
  path.join(REPO_ROOT, "dist", "composition", "createApplication.js"),
).href;
const DIST_SANDBOX_URL = pathToFileURL(
  path.join(REPO_ROOT, "dist", "modules", "sandbox", "public.js"),
).href;
const DIST_STORAGE_BACKENDS_URL = pathToFileURL(
  path.join(REPO_ROOT, "dist", "composition", "createStorageBackends.js"),
).href;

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

function initTsGitRepo(repoDir: string, initialValue = 1): void {
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({
      name: "lock-coord-repo",
      version: "1.0.0",
      type: "module",
      scripts: { test: 'node -e "process.exit(0)"' },
    }),
    "utf8",
  );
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
  fs.writeFileSync(
    path.join(repoDir, "src", "index.ts"),
    `export function value(): number {\n  return ${String(initialValue)};\n}\n`,
    "utf8",
  );
  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "Fasc Lock Test"]);
  runGit(repoDir, ["config", "user.email", "lock-test@example.com"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "--no-verify", "-m", "chore: initial"]);
}

function buildIsolatedOsUserEnv(
  userHomeDir: string,
  stateDir: string,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    [STATE_DIR_ENV_VAR]: stateDir,
    LOCALAPPDATA: path.join(userHomeDir, "LocalAppData"),
    XDG_STATE_HOME: path.join(userHomeDir, "xdg-state"),
    HOME: userHomeDir,
    USERPROFILE: userHomeDir,
  };
  // Explicitly clear test-harness lock override so both child processes prove default OS user coordination root!
  delete env[LOCK_COORDINATION_DIR_ENV_VAR];
  return env;
}

function writeLockHolderWorker(scriptPath: string): void {
  fs.writeFileSync(
    scriptPath,
    `
import { createStorageBackends } from ${JSON.stringify(DIST_STORAGE_BACKENDS_URL)};
import { createSandboxManager } from ${JSON.stringify(DIST_SANDBOX_URL)};

const [targetPath, managedTempRoot] = process.argv.slice(2);
const { repoWriteLock } = createStorageBackends();
const manager = createSandboxManager({ managedTempRoot, repoWriteLock });
const res = await manager.begin({ workspacePath: targetPath });
if (!res.ok) {
  process.stdout.write("ERR:" + res.error.code + ":" + res.error.message + "\\n");
  process.exit(0);
}
process.stdout.write("LOCKED:" + res.value.id + "\\n");

process.stdin.setEncoding("utf8");
await new Promise((resolve) => {
  process.stdin.on("data", (chunk) => {
    if (String(chunk).includes("RELEASE")) resolve();
  });
  process.stdin.on("end", resolve);
});
await res.value.rollback();
process.stdout.write("RELEASED\\n");
`,
    "utf8",
  );
}

function writePatchAttemptWorker(scriptPath: string): void {
  fs.writeFileSync(
    scriptPath,
    `
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createApplication } from ${JSON.stringify(DIST_CREATE_APP_URL)};

const [targetPath, managedTempRoot] = process.argv.slice(2);
const app = createApplication({ sandboxOptions: { managedTempRoot } });
try {
  const indexAbs = path.join(targetPath, "src", "index.ts");
  const before = fs.readFileSync(indexAbs, "utf8");
  const normalized = before.replace(/\\r\\n/g, "\\n");
  const fp = crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
  const outcome = await app.executeSafeRefactorStep({
    targetPath,
    executionAuthorization: {
      granted: true,
      scope: "project_test_execution",
      grantedBy: "lock-coord-test",
      reason: "Verify real cross-process commit",
    },
    transform: {
      kind: "verifiedPatch",
      mode: "refactor",
      intent: "general_refactor",
      operations: [
        {
          kind: "edit_hunks",
          path: "src/index.ts",
          expectedBeforeFingerprint: fp,
          hunks: [{ oldText: "return 1;", newText: "return 2;" }],
        },
      ],
    },
  });
  process.stdout.write(JSON.stringify({
    status: outcome.status,
    code: outcome.status === "blocked" || outcome.status === "rolled_back" || outcome.status === "failed"
      ? outcome.reason.code
      : null,
    message: outcome.status === "blocked" || outcome.status === "rolled_back" || outcome.status === "failed"
      ? outcome.reason.message
      : null,
    evidenceId: outcome.evidenceId,
  }) + "\\n");
} finally {
  await app.dispose();
}
`,
    "utf8",
  );
}

async function startHolderProcess(params: {
  readonly workerPath: string;
  readonly targetPath: string;
  readonly managedTempRoot: string;
  readonly env: Record<string, string | undefined>;
}): Promise<{
  readonly txId: string;
  release(): Promise<void>;
  killHard(): Promise<void>;
}> {
  const child = spawn(
    process.execPath,
    [params.workerPath, params.targetPath, params.managedTempRoot],
    {
      cwd: REPO_ROOT,
      env: params.env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  const exitPromise = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });

  const txId = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      const match = /LOCKED:([^\r\n]+)/.exec(stdout);
      if (match?.[1] !== undefined) {
        resolve(match[1]);
      }
      const errMatch = /ERR:([^\r\n]+)/.exec(stdout);
      if (errMatch?.[1] !== undefined) {
        reject(new Error(`Holder failed to lock: ${errMatch[1]}`));
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (!stdout.includes("LOCKED:")) {
        reject(new Error(`Holder exited early (${String(code)}): ${stdout} ${stderr}`));
      }
    });
  });

  return {
    txId,
    async release(): Promise<void> {
      if (child.exitCode !== null) {
        return;
      }
      child.stdin.write("RELEASE\n");
      child.stdin.end();
      await exitPromise;
    },
    async killHard(): Promise<void> {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
      await exitPromise;
    },
  };
}

async function runPatchWorkerProcess(params: {
  readonly workerPath: string;
  readonly targetPath: string;
  readonly managedTempRoot: string;
  readonly env: Record<string, string | undefined>;
  readonly cwd?: string;
}): Promise<{
  readonly status: string;
  readonly code: string | null;
  readonly message: string | null;
  readonly evidenceId: string;
}> {
  const stdout = execFileSync(
    process.execPath,
    [params.workerPath, params.targetPath, params.managedTempRoot],
    {
      cwd: params.cwd ?? REPO_ROOT,
      env: params.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const lastLine = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  return JSON.parse(lastLine) as {
    readonly status: string;
    readonly code: string | null;
    readonly message: string | null;
    readonly evidenceId: string;
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
});

describe("cross-process write lock coordination (M30 30.6 / D-21)", () => {
  it("enforces mutual exclusion across different FASC_STATE_DIR, path aliases, and linked Git worktrees until holder releases", async () => {
    const root = makeTempDir("fasc-306-coord-");
    const userHome = path.join(root, "user-home");
    const stateA = path.join(root, "state-a");
    const stateB = path.join(root, "state-b");
    const managedTempRoot = path.join(root, "wt-root");
    const repoOne = path.join(root, "repo-one");
    const linkedWt = path.join(root, "repo-one-linked-wt");
    fs.mkdirSync(userHome, { recursive: true });
    fs.mkdirSync(managedTempRoot, { recursive: true });

    initTsGitRepo(repoOne, 1);
    runGit(repoOne, ["worktree", "add", "-b", "feature/linked-wt", linkedWt, "HEAD"]);

    const holderWorker = path.join(root, "holder.mjs");
    const patchWorker = path.join(root, "patcher.mjs");
    writeLockHolderWorker(holderWorker);
    writePatchAttemptWorker(patchWorker);

    const holder = await startHolderProcess({
      workerPath: holderWorker,
      targetPath: repoOne,
      managedTempRoot,
      env: buildIsolatedOsUserEnv(userHome, stateA),
    });

    try {
      // 1) Same repo + DIFFERENT FASC_STATE_DIR -> must contend on the SAME OS user coordination lock.
      const diffStateRes = await runPatchWorkerProcess({
        workerPath: patchWorker,
        targetPath: repoOne,
        managedTempRoot,
        env: buildIsolatedOsUserEnv(userHome, stateB),
      });
      expect(diffStateRes.status).toBe("blocked");
      expect(diffStateRes.code).toBe("REPO_WRITE_LOCKED");
      expect(diffStateRes.message).toMatch(/older fasc/i);
      // Evidence for session B stays partitioned inside stateB!
      expect(fs.existsSync(path.join(stateB, "evidence"))).toBe(true);

      // 2) Path alias (relative path with .. and Windows case variant) -> must contend on same lock.
      const aliasTarget =
        process.platform === "win32"
          ? path.join(root.toUpperCase(), "repo-one", "..", "REPO-ONE")
          : path.join(root, "repo-one", ".", "src", "..");
      const aliasRes = await runPatchWorkerProcess({
        workerPath: patchWorker,
        targetPath: aliasTarget,
        managedTempRoot,
        env: buildIsolatedOsUserEnv(userHome, stateB),
      });
      expect(aliasRes.status).toBe("blocked");
      expect(aliasRes.code).toBe("REPO_WRITE_LOCKED");

      // 3) Linked Git worktree (`git worktree add`) -> shares git-common-dir, must contend on same lock!
      const linkedWtRes = await runPatchWorkerProcess({
        workerPath: patchWorker,
        targetPath: linkedWt,
        managedTempRoot,
        env: buildIsolatedOsUserEnv(userHome, stateB),
      });
      expect(linkedWtRes.status).toBe("blocked");
      expect(linkedWtRes.code).toBe("REPO_WRITE_LOCKED");
    } finally {
      await holder.release();
    }

    // After holder releases cleanly, repoOne write succeeds!
    const afterRelease = await runPatchWorkerProcess({
      workerPath: patchWorker,
      targetPath: repoOne,
      managedTempRoot,
      env: buildIsolatedOsUserEnv(userHome, stateB),
    });
    expect(afterRelease.status).toBe("committed");
    expect(fs.readFileSync(path.join(repoOne, "src", "index.ts"), "utf8")).toContain("return 2;");
  }, 60_000);

  it("allows different repos to commit in parallel while surfacing MCP WORKSPACE_BUSY on locked linked worktrees", async () => {
    const root = makeTempDir("fasc-306-parallel-mcp-");
    const userHome = path.join(root, "user-home");
    const stateA = path.join(root, "state-a");
    const stateC = path.join(root, "state-c");
    const managedTempRoot = path.join(root, "wt-root");
    const repoOne = path.join(root, "repo-one");
    const repoTwo = path.join(root, "repo-two");
    const linkedWt = path.join(root, "repo-one-linked-wt");
    fs.mkdirSync(userHome, { recursive: true });
    fs.mkdirSync(managedTempRoot, { recursive: true });

    initTsGitRepo(repoOne, 1);
    initTsGitRepo(repoTwo, 1);
    runGit(repoOne, ["worktree", "add", "-b", "feature/linked-wt", linkedWt, "HEAD"]);

    const holderWorker = path.join(root, "holder.mjs");
    const patchWorker = path.join(root, "patcher.mjs");
    writeLockHolderWorker(holderWorker);
    writePatchAttemptWorker(patchWorker);

    const holder = await startHolderProcess({
      workerPath: holderWorker,
      targetPath: repoOne,
      managedTempRoot,
      env: buildIsolatedOsUserEnv(userHome, stateA),
    });

    try {
      // 1b) MCP apply_verified_patch against the same locked repo (with a separate stateRoot) surfaces WORKSPACE_BUSY.
      const mcpEnv = buildIsolatedOsUserEnv(userHome, path.join(root, "state-mcp"));
      const mcpApp = createApplication({
        stateRoot: path.join(root, "state-mcp"),
        storageEnvironment: { env: mcpEnv, homedir: () => userHome },
        sandboxOptions: { managedTempRoot },
      });
      const mcpHandle = createMcpServerInstance(mcpApp);
      const mcpClient = new Client({ name: "lock-coord-mcp", version: "1.0.0" });
      const [cTrans, sTrans] = InMemoryTransport.createLinkedPair();
      await Promise.all([mcpHandle.connect(sTrans), mcpClient.connect(cTrans)]);
      try {
        const beforeText = fs.readFileSync(path.join(repoOne, "src", "index.ts"), "utf8");
        const mcpRes = await mcpClient.callTool({
          name: "apply_verified_patch",
          arguments: {
            workspacePath: linkedWt,
            operations: [
              {
                kind: "edit_hunks",
                path: "src/index.ts",
                expectedBeforeFingerprint: computeContentFingerprint(beforeText),
                hunks: [{ oldText: "return 1;", newText: "return 2;" }],
              },
            ],
          },
        });
        expect(mcpRes.isError).toBe(true);
        const mcpPayload = JSON.parse(
          (mcpRes.content as Array<{ type: string; text: string }>)[0]!.text,
        ) as { readonly error?: { readonly code?: string } };
        expect(mcpPayload.error?.code).toBe("WORKSPACE_BUSY");
      } finally {
        await mcpClient.close();
        await mcpHandle.shutdown();
        await mcpApp.dispose();
      }

      // 4) DIFFERENT repository -> MUST run and commit in parallel while repoOne is locked!
      const otherRepoRes = await runPatchWorkerProcess({
        workerPath: patchWorker,
        targetPath: repoTwo,
        managedTempRoot,
        env: buildIsolatedOsUserEnv(userHome, stateC),
      });
      expect(otherRepoRes.status).toBe("committed");
      expect(fs.readFileSync(path.join(repoTwo, "src", "index.ts"), "utf8")).toContain("return 2;");
    } finally {
      await holder.release();
    }
  }, 60_000);

  it("fails closed with LOCK_COORDINATION_UNAVAILABLE when coordination root is unusable and refuses to auto-delete unknown_owner locks", async () => {
    const root = makeTempDir("fasc-306-failclosed-");
    const repoDir = path.join(root, "repo");
    const stateRoot = path.join(root, "state");
    const managedTempRoot = path.join(root, "wt");
    initTsGitRepo(repoDir, 1);

    // 1) Coordination root blocked by a regular file -> fail closed with LOCK_COORDINATION_UNAVAILABLE.
    const blockingFile = path.join(root, "blocked-coord-root");
    fs.writeFileSync(blockingFile, "not a directory\n", "utf8");
    const brokenApp = createApplication({
      stateRoot,
      lockCoordinationRoot: blockingFile,
      sandboxOptions: { managedTempRoot },
    });
    try {
      const before = fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8");
      const blocked = await brokenApp.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "edit_hunks",
              path: "src/index.ts",
              expectedBeforeFingerprint: computeContentFingerprint(before),
              hunks: [{ oldText: "return 1;", newText: "return 9;" }],
            },
          ],
        },
      });
      expect(blocked.status).toBe("blocked");
      if (blocked.status === "blocked") {
        expect(blocked.reason.code).toBe("LOCK_COORDINATION_UNAVAILABLE");
      }
      expect(fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8")).toBe(before);

      const statusRes = await brokenApp.sandboxStatus({ workspacePath: repoDir });
      expect(statusRes.ok).toBe(false);
      if (!statusRes.ok) {
        expect(statusRes.error.code).toBe("LOCK_COORDINATION_UNAVAILABLE");
      }
    } finally {
      await brokenApp.dispose();
    }

    // 2) Unknown-owner lock file -> status reports unknown_owner, writes block with WORKSPACE_BUSY, recover --apply refuses to delete it.
    const coordRoot = path.join(root, "coord-unknown");
    const canonicalGitCommonDir = fs.realpathSync.native(path.join(repoDir, ".git"));
    const lockPath = resolveRepoLockFilePath(coordRoot, canonicalGitCommonDir);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, "{ \"foreign\": true }\n", "utf8");

    const app = createApplication({
      stateRoot,
      lockCoordinationRoot: coordRoot,
      sandboxOptions: { managedTempRoot },
    });
    try {
      const st = await app.sandboxStatus({ workspacePath: repoDir });
      expect(st.ok).toBe(true);
      if (st.ok) {
        expect(st.value.inventory.lockStatus.status).toBe("unknown_owner");
      }

      const recover = await app.sandboxRecover({ workspacePath: repoDir, apply: true });
      expect(recover.ok).toBe(false);
      if (!recover.ok) {
        expect(recover.error.code).toBe("REPO_WRITE_LOCKED");
        expect(recover.error.message).toMatch(/unknown owner/i);
      }
      // Crucial invariant: unknown-owner lock MUST NOT be auto-deleted.
      expect(fs.existsSync(lockPath)).toBe(true);
      expect(fs.readFileSync(lockPath, "utf8")).toBe("{ \"foreign\": true }\n");

      const before = fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8");
      const writeBlocked = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "edit_hunks",
              path: "src/index.ts",
              expectedBeforeFingerprint: computeContentFingerprint(before),
              hunks: [{ oldText: "return 1;", newText: "return 7;" }],
            },
          ],
        },
      });
      expect(writeBlocked.status).toBe("blocked");
      if (writeBlocked.status === "blocked") {
        expect(writeBlocked.reason.code).toBe("REPO_WRITE_LOCKED");
        expect(writeBlocked.reason.message).toMatch(/unknown owner/i);
      }
      expect(fs.existsSync(lockPath)).toBe(true);
    } finally {
      await app.dispose();
    }
  }, 60_000);
});

it.each(["advance", "switch"])("R4.1 rejects %s at the lock boundary", async (change) => {
  const root = makeTempDir("fasc-revision-");
  const repo = path.join(root, "repo");
  initTsGitRepo(repo);
  const before = fs.readFileSync(path.join(repo, "src/index.ts"), "utf8");
  const inner = createInMemoryRepoWriteLock();
  let key = "";
  let head = "";
  const app = createApplication({
    stateRoot: path.join(root, "state"),
    sandboxOptions: {
      managedTempRoot: path.join(root, "wt"),
      repoWriteLock: {
        ...inner,
        tryAcquire(id, owner) {
          key = id;
          if (change === "advance") {
            fs.writeFileSync(path.join(repo, "notes.txt"), "another process");
            runGit(repo, ["add", "notes.txt"]);
            runGit(repo, ["commit", "-m", "unrelated"]);
          } else {
            runGit(repo, ["switch", "-c", "another"]);
          }
          head = runGit(repo, ["rev-parse", "HEAD"]);
          return inner.tryAcquire(id, owner);
        },
      },
    },
  });
  try {
    const result = await app.executeSafeRefactorStep({
      targetPath: repo,
      ...(change === "switch" ? { expectedRevision: runGit(repo, ["rev-parse", "HEAD"]) } : {}),
      transform: {
        kind: "verifiedPatch", mode: "refactor", intent: "general_refactor",
        operations: [{ kind: "edit_hunks", path: "src/index.ts",
          expectedBeforeFingerprint: computeContentFingerprint(before),
          hunks: [{ oldText: "return 1;", newText: "return 9;" }] }],
      },
    });
    expect(key).not.toBe("");
    expect(result).toMatchObject({ status: "blocked", reason: { code: "REVISION_MISMATCH" } });
    expect(runGit(repo, ["rev-parse", "HEAD"])).toBe(head);
    expect(runGit(repo, ["status", "--porcelain"])).toBe("");
    expect(runGit(repo, ["worktree", "list", "--porcelain"]).match(/^worktree /gm)).toHaveLength(1);
    expect(runGit(repo, ["branch", "--format=%(refname:short)"]).split("\n").sort())
      .toEqual(change === "switch" ? ["another", "main"] : ["main"]);
    expect(inner.inspect(key).status).toBe("unlocked");
    expect(fs.readFileSync(path.join(repo, "src/index.ts"), "utf8")).toBe(before);
  } finally {
    await app.dispose();
  }
});
