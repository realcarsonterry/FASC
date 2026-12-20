import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import type { Application } from "../../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../../src/languages/go/public.js";
import type {
  GoBuildConditionsInput,
  GoProcessRunner,
} from "../../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../../src/languages/typescript/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../../src/modules/verification/public.js";
import type {
  VerificationGateId,
  VerificationPolicy,
} from "../../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { deriveCacheRepoHash, resolveRepoCacheDir } from "../../../src/platform/storage/index.js";
import { err } from "../../../src/shared/result.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

const deterministicMissingGo: GoProcessRunner = async () =>
  err({ code: "SPAWN_FAILED", message: "simulated absent go binary" });

function createTempGoGitRepo(files: Readonly<Record<string, string>>): {
  readonly repoDir: string;
  readonly stateDir: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-go-selection-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  fs.mkdirSync(stateDir, { recursive: true });

  const git = (args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd: repoDir, stdio: "ignore" });
  };
  git(["init", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["config", "user.name", "Fasc Go Selection"]);
  git(["config", "user.email", "go-selection@fasc.local"]);
  git(["add", "."]);
  git(["commit", "-m", "chore: go build-selection fixture"]);
  return { repoDir, stateDir };
}

function createApp(stateRoot: string, buildConditions?: GoBuildConditionsInput): Application {
  return createApplication({
    storageMode: "file",
    stateRoot,
    languageAdapters: [
      createTypeScriptLanguageAdapter(),
      createPythonLanguageAdapter(),
      createGoLanguageAdapter({
        verification: { processRunner: deterministicMissingGo },
        ...(buildConditions !== undefined ? { buildConditions } : {}),
      }),
    ],
  });
}

async function analyzeWith(
  repoDir: string,
  stateRoot: string,
  buildConditions?: GoBuildConditionsInput,
) {
  const app = createApp(stateRoot, buildConditions);
  try {
    const analyzed = await app.analyzeWorkspace({ targetPath: repoDir });
    if (!analyzed.ok) {
      throw new Error(`analyzeWorkspace failed [${analyzed.error.code}]: ${analyzed.error.message}`);
    }
    return analyzed.value;
  } finally {
    await app.dispose();
  }
}

function edgesOf(report: Awaited<ReturnType<typeof analyzeWith>>): readonly string[] {
  return report.dependencyGraph.edges
    .map((edge) => `${edge.from} -> ${edge.to} [${edge.kind}]`)
    .sort();
}

function filesOf(report: Awaited<ReturnType<typeof analyzeWith>>): readonly string[] {
  return report.dependencyGraph.files.map((file) => file.path).sort();
}

function buildPublicApiOnlyPolicy(): VerificationPolicy {
  const rule = (id: VerificationGateId): { enabled: boolean; required: boolean } => ({
    enabled: id === "public_api",
    required: id === "public_api",
  });
  return {
    ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
    gates: {
      typecheck: rule("typecheck"),
      public_api: rule("public_api"),
      architecture_fitness: rule("architecture_fitness"),
      external_checks: rule("external_checks"),
      project_tests: rule("project_tests"),
    },
  };
}

const LINUX_CONDITIONS: GoBuildConditionsInput = { goos: "linux", goarch: "amd64", tags: [] };
const WINDOWS_TAGGED_CONDITIONS: GoBuildConditionsInput = {
  goos: "windows",
  goarch: "amd64",
  tags: ["extra"],
};

const SWITCHABLE_FILES: Readonly<Record<string, string>> = {
  "go.mod": "module example.com/selection\n\ngo 1.21\n",
  "app/main.go":
    'package main\n\nimport (\n\t"example.com/selection/extra"\n\t"example.com/selection/lib"\n)\n\nfunc main() {\n\t_ = lib.Value()\n\t_ = extra.Extra()\n}\n',
  "lib/a_linux.go":
    "//go:build linux\n\npackage lib\n\nfunc LinuxValue() int { return 1 }\n",
  "lib/b.go": "package lib\n\nfunc Value() int { return 2 }\n",
  "lib/c_windows.go":
    "//go:build windows\n\npackage lib\n\nfunc WindowsValue() int { return 3 }\n",
  "extra/extra.go": "//go:build extra\n\npackage extra\n\nfunc Extra() int { return 4 }\n",
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Go build selection drives files, packages, edges and cache keys", () => {
  it("switches platform and tags consistently across cold and hot reads without cross-reading", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SWITCHABLE_FILES);

    const linuxCold = await analyzeWith(repoDir, stateDir, LINUX_CONDITIONS);
    const linuxHot = await analyzeWith(repoDir, stateDir, LINUX_CONDITIONS);
    const windowsCold = await analyzeWith(repoDir, stateDir, WINDOWS_TAGGED_CONDITIONS);
    const windowsHot = await analyzeWith(repoDir, stateDir, WINDOWS_TAGGED_CONDITIONS);
    const linuxAgain = await analyzeWith(repoDir, stateDir, LINUX_CONDITIONS);

    expect(edgesOf(linuxCold)).toEqual(["app/main.go -> lib/a_linux.go [runtime]"]);
    expect(edgesOf(windowsCold)).toEqual([
      "app/main.go -> extra/extra.go [runtime]",
      "app/main.go -> lib/b.go [runtime]",
    ]);

    expect(filesOf(linuxCold)).toContain("lib/a_linux.go");
    expect(filesOf(linuxCold)).not.toContain("lib/c_windows.go");
    expect(filesOf(linuxCold)).not.toContain("extra/extra.go");
    expect(filesOf(windowsCold)).toContain("lib/c_windows.go");
    expect(filesOf(windowsCold)).toContain("extra/extra.go");
    expect(filesOf(windowsCold)).not.toContain("lib/a_linux.go");

    // Hot reads must be identical to their own cold read, never to the other context.
    expect(linuxHot).toEqual(linuxCold);
    expect(windowsHot).toEqual(windowsCold);
    expect(linuxAgain).toEqual(linuxCold);
    expect(edgesOf(windowsCold)).not.toEqual(edgesOf(linuxCold));

    const repoCacheDir = resolveRepoCacheDir(
      stateDir,
      deriveCacheRepoHash(linuxCold.workspace.workspaceId),
    );
    expect(
      fs.readdirSync(repoCacheDir).filter((file) => file.endsWith(".json")).length,
    ).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it("keys the Go public API snapshot by package import path and folds build conditions into its fingerprint", async () => {
    const { repoDir } = createTempGoGitRepo(SWITCHABLE_FILES);
    const adapter = createGoLanguageAdapter({ buildConditions: LINUX_CONDITIONS });
    const detected = await adapter.detector.detectProjects({ workspaceRootAbs: repoDir });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;
    const projectUnit = detected.value[0];
    if (projectUnit === undefined) return;

    const opened = await adapter.analysis.openSession({ workspaceRootAbs: repoDir, projectUnit });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    try {
      const snapshot = await opened.value.capturePublicApi();
      expect(snapshot.ok).toBe(true);
      if (!snapshot.ok) return;
      const keys = snapshot.value.exports.map((entry) => `${entry.entryFile}::${entry.name}`);
      expect(keys).toContain("example.com/selection/lib::Value");
      expect(keys).toContain("example.com/selection/lib::LinuxValue");
      expect(keys).not.toContain("example.com/selection/lib::WindowsValue");
      expect(keys.some((key) => key.includes("extra::Extra"))).toBe(false);
      expect(snapshot.value.entryFiles).toContain("lib/a_linux.go");
      expect(snapshot.value.configFingerprint.options["buildSelection"]).toBe(
        adapter.analysis.factContextFingerprint,
      );
    } finally {
      await opened.value.dispose();
    }
  }, 60_000);

  it("keeps read-only analysis but blocks writes when build participation cannot be confirmed", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo({
      "go.mod": "module example.com/unresolved\n\ngo 1.21\n",
      "app/main.go":
        'package main\n\nimport "example.com/unresolved/lib"\n\nfunc main() { _ = lib.Value() }\n',
      "lib/lib.go": "package lib\n\nfunc Value() int { return 1 }\n",
      "lib/bad.go": "//go:build linux/amd64\n\npackage lib\n\nfunc Bad() int { return 2 }\n",
    });

    const analyzed = await analyzeWith(repoDir, stateDir, LINUX_CONDITIONS);
    expect(filesOf(analyzed)).toContain("lib/bad.go");
    expect(
      analyzed.unknowns.limitations.some((item) =>
        item.includes("could not be statically confirmed"),
      ),
    ).toBe(true);

    const app = createApp(stateDir, LINUX_CONDITIONS);
    try {
      const target = "lib/lib.go" as WorkspacePath;
      const before = fs.readFileSync(path.join(repoDir, target), "utf8");
      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: target,
              expectedBeforeFingerprint: computeContentFingerprint(before),
              content: `${before}\n// touched by the conservative write-block test\n`,
            },
          ],
        },
        verificationPolicy: buildPublicApiOnlyPolicy(),
      });

      // Task 05 (D-04 preflight hardening): a REQUIRED Public API gate whose protection scope
      // cannot be resolved now blocks at preflight, BEFORE any worktree transaction is created
      // (executeSafeRefactorStep runs runPreflightCheck before beginAndRunTransaction). This is
      // strictly better than the task-03 behaviour asserted here previously ('rolled_back' after
      // a wasted worktree write): the verdict is still a hard write refusal with the dedicated
      // BUILD_CONTEXT_UNRESOLVED reason, but the target repository is never touched at all and
      // no gate report exists because verification never ran.
      expect(outcome.status).toBe("blocked");
      expect("gateReport" in outcome).toBe(false);
      if (outcome.status !== "blocked") return;
      expect(outcome.reason.code).toBe("BUILD_CONTEXT_UNRESOLVED");
      expect(outcome.reason.message).toContain("build participation cannot be statically confirmed");
      expect(outcome.reason.message).toContain("Public API gate is required");
      expect(fs.readFileSync(path.join(repoDir, target), "utf8")).toBe(before);
    } finally {
      await app.dispose();
    }
  }, 120_000);
});
