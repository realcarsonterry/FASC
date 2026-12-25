import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import type { CliIo } from "../../../src/adapters/cli/types.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { createTypeScriptLanguageAdapter, TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import type { TsLocalCompilerProcessRunner } from "../../../src/languages/typescript/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  isExecutableConfigAuthorized,
  isLocalToolchainAuthorized,
  isValidExecutionAuthorization,
  runTypeCheckGate,
} from "../../../src/modules/verification/public.js";
import type {
  ExecutionAuthorization,
  VerificationDiagnosticsSnapshot,
  VerificationPolicy,
} from "../../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { runProcess } from "../../../src/platform/process/runProcess.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mustPath(raw: string) {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

const DEFAULT_PROJECT_ID = (() => {
  const res = formatProjectUnitId({ languageId: TYPESCRIPT_LANGUAGE_ID, rootPath: "." });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
})();

const STATIC_POLICY: VerificationPolicy = {
  ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
  gates: {
    ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
    external_checks: { enabled: false, required: false },
    project_tests: { enabled: false, required: false },
  },
};

async function initGitRepo(repoDir: string): Promise<void> {
  const git = async (args: readonly string[]) => {
    const res = await runProcess({
      command: "git",
      args,
      cwd: repoDir,
      envOverrides: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    if (!res.ok || res.value.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed`);
    }
  };
  await git(["init", "-b", "main"]);
  await git(["config", "user.name", "Test"]);
  await git(["config", "user.email", "test@example.com"]);
  await git(["config", "core.autocrlf", "false"]);
  await git(["add", "."]);
  await git(["commit", "--no-verify", "-m", "init"]);
}

function installLocalFakeTsc(repoDir: string, version: string, scriptBody: string): void {
  const tsDir = path.join(repoDir, "node_modules", "typescript");
  fs.mkdirSync(path.join(tsDir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(tsDir, "package.json"), JSON.stringify({ name: "typescript", version }), "utf8");
  fs.writeFileSync(path.join(tsDir, "bin", "tsc"), scriptBody, "utf8");
}

function createTs5107Fixture(repoDir: string): void {
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2020",
          module: "CommonJS",
          moduleResolution: "node",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "src", "index.ts"),
    "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, ".gitignore"), "node_modules/\n", "utf8");
}

function createMemoryIo(): { readonly io: CliIo; readonly stdout: string[]; readonly stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      writeStdout: (chunk: string) => stdout.push(chunk),
      writeStderr: (chunk: string) => stderr.push(chunk),
    },
  };
}

function makeComparableSnapshot(
  overrides: Partial<NonNullable<VerificationDiagnosticsSnapshot["comparability"]>>,
): VerificationDiagnosticsSnapshot {
  const base = {
    toolchainSource: "builtin" as const,
    analyzerName: "typescript",
    analyzerVersion: "6.0.3",
    configFingerprintHash: "cfg_aaa",
    dependencyContextHash: "node_deps:none",
    ...overrides,
  };
  return {
    languageId: TYPESCRIPT_LANGUAGE_ID,
    projectId: DEFAULT_PROJECT_ID,
    analyzer: { name: base.analyzerName, version: base.analyzerVersion },
    comparability: base,
    summary: { total: 0, errorCount: 0, warningCount: 0, suggestionCount: 0, messageCount: 0 },
    diagnostics: [],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M30 30.3 local TS compiler authorization, comparability & diagnostic transparency (D-07)", () => {
  it("keeps local_toolchain_execution strictly separate from project_test_execution and executable_config_execution", () => {
    const testOnly: ExecutionAuthorization = {
      granted: true,
      scope: "project_test_execution",
      grantedBy: "cli:--allow-exec",
    };
    expect(isValidExecutionAuthorization(testOnly)).toBe(true);
    expect(isLocalToolchainAuthorized(testOnly)).toBe(false);
    expect(isExecutableConfigAuthorized(testOnly, "depcruise")).toBe(false);

    const localOnly: ExecutionAuthorization = {
      granted: true,
      scope: "local_toolchain_execution",
      grantedBy: "cli:--allow-local-toolchain",
    };
    expect(isLocalToolchainAuthorized(localOnly)).toBe(true);
    expect(isValidExecutionAuthorization(localOnly)).toBe(false);
    expect(isExecutableConfigAuthorized(localOnly, "depcruise")).toBe(false);

    const combined: ExecutionAuthorization = {
      granted: true,
      scope: "project_test_execution",
      additionalScopes: ["local_toolchain_execution"],
      grantedBy: "cli:tests+local_toolchain",
    };
    expect(isValidExecutionAuthorization(combined)).toBe(true);
    expect(isLocalToolchainAuthorized(combined)).toBe(true);
    expect(isExecutableConfigAuthorized(combined, "depcruise")).toBe(false);
  });

  it("fails closed with TOOLCHAIN_INCOMPARABLE on version, source, config, or dependency mismatch", async () => {
    const baseline = makeComparableSnapshot({});
    const mismatchCases = [
      { label: "version", cand: makeComparableSnapshot({ analyzerVersion: "5.5.3" }), match: /version mismatch/i },
      { label: "source", cand: makeComparableSnapshot({ toolchainSource: "local_tsc" }), match: /source mismatch/i },
      { label: "config", cand: makeComparableSnapshot({ configFingerprintHash: "cfg_bbb" }), match: /config fingerprint/i },
      { label: "dependency", cand: makeComparableSnapshot({ dependencyContextHash: "node_deps:available" }), match: /dependency condition/i },
    ];

    for (const testCase of mismatchCases) {
      const report = await runTypeCheckGate({
        provider: {
          collectBaseline: () => ok(baseline),
          collectCandidate: () => ok(testCase.cand),
        },
        policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.typecheck,
      });
      expect(report.status, testCase.label).toBe("inconclusive");
      expect(report.reasonCode, testCase.label).toBe("TOOLCHAIN_INCOMPARABLE");
      expect(report.summary, testCase.label).toMatch(testCase.match);
    }
  });

  it("never spawns local tsc when unauthorized (even with project_test_execution), and surfaces TS5107 with source and tsconfig.json pointer", async () => {
    const outer = makeTempDir("fasc-ts5107-unauth-");
    const repoDir = path.join(outer, "repo");
    createTs5107Fixture(repoDir);
    installLocalFakeTsc(repoDir, "5.5.3", "process.exit(0);\n");

    let spawnCount = 0;
    const countingRunner: TsLocalCompilerProcessRunner = async () => {
      spawnCount += 1;
      return ok({
        exitCode: 0,
        signal: null,
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        terminationReason: "completed",
        durationMs: 1,
      });
    };

    const app = createApplication({
      storageMode: "memory",
      languageAdapters: [
        createTypeScriptLanguageAdapter({ verification: { localCompilerRunner: countingRunner } }),
      ],
    });
    try {
      // 1) Standalone verify with --allow-exec ONLY -> must stay builtin, 0 spawn, show TS5107 + source + tsconfig.json (no fabricated line number)
      const mem = createMemoryIo();
      const exitCode = await runCli(["node", "fasc", "verify", repoDir, "--allow-exec"], app, mem.io);
      expect(exitCode).toBe(1);
      expect(spawnCount).toBe(0);
      const text = mem.stdout.join("");
      expect(text).toContain("source: builtin");
      expect(text).toContain("TS5107");
      expect(text).toContain("tsconfig.json");
      expect(text).not.toMatch(/tsconfig\.json:0:0/);

      // 2) Explicitly requesting --typecheck-engine local without --allow-local-toolchain -> needs_approval + 0 spawn
      const verifyLocalUnauth = await app.verifyWorkspace({
        targetPath: repoDir,
        typecheckEngine: "local",
        authorization: {
          granted: true,
          scope: "project_test_execution",
          grantedBy: "test",
        },
        policy: STATIC_POLICY,
      });
      expect(verifyLocalUnauth.ok).toBe(true);
      expect(spawnCount).toBe(0);
      if (verifyLocalUnauth.ok) {
        const tc = verifyLocalUnauth.value.verification.gates.find((g) => g.gateId === "typecheck");
        expect(tc?.status).toBe("needs_approval");
        expect(tc?.reasonCode).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
      }
    } finally {
      await app.dispose();
    }
  });

  it("handles pre-existing TS5107 via baseline diff without false blocking, while blocking real new errors", async () => {
    const outer = makeTempDir("fasc-ts5107-tx-");
    const repoDir = path.join(outer, "repo");
    const wtRoot = path.join(outer, "wt");
    fs.mkdirSync(wtRoot, { recursive: true });
    createTs5107Fixture(repoDir);
    await initGitRepo(repoDir);

    const app = createApplication({
      storageMode: "memory",
      sandboxOptions: { managedTempRoot: wtRoot },
    });
    try {
      const originalSrc = fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8");
      // 1) Clean refactor on a project with pre-existing TS5107 -> passes via BASELINE_ERRORS_DISCLOSED
      const cleanOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: STATIC_POLICY,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: mustPath("src/index.ts"),
              content: "export function add(a: number, b: number): number {\n  const sum = a + b;\n  return sum;\n}\n",
              expectedBeforeFingerprint: computeContentFingerprint(originalSrc),
            },
          ],
        },
      });
      expect(cleanOutcome.status).toBe("committed");
      if (cleanOutcome.status === "committed") {
        const tc = cleanOutcome.gateReport.gates.find((g) => g.gateId === "typecheck");
        expect(tc?.status).toBe("passed");
        expect(tc?.reasonCode).toBe("BASELINE_ERRORS_DISCLOSED");
        if (tc?.details.kind === "typecheck") {
          expect(tc.details.toolchainSource).toBe("builtin");
          expect(tc.details.preExistingErrorCount).toBeGreaterThanOrEqual(1);
          expect(tc.details.newErrorCount).toBe(0);
        }
      }

      // 2) Introducing a real type error on top of TS5107 -> rolled_back with NEW_TYPE_ERRORS
      const updatedSrc = fs.readFileSync(path.join(repoDir, "src", "index.ts"), "utf8");
      const brokenOutcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: STATIC_POLICY,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            {
              kind: "replace_full",
              path: mustPath("src/index.ts"),
              content: "export function add(a: number, b: number): number {\n  const bad: number = 'oops';\n  return a + b;\n}\n",
              expectedBeforeFingerprint: computeContentFingerprint(updatedSrc),
            },
          ],
        },
      });
      expect(brokenOutcome.status).toBe("rolled_back");
      if (brokenOutcome.status === "rolled_back" && brokenOutcome.gateReport !== null) {
        const tc = brokenOutcome.gateReport.gates.find((g) => g.gateId === "typecheck");
        expect(tc?.status).toBe("failed");
        expect(tc?.reasonCode).toBe("NEW_TYPE_ERRORS");
        if (tc?.details.kind === "typecheck") {
          expect(tc.details.newErrors.some((d) => d.code === 2322 && d.file === "src/index.ts")).toBe(true);
        }
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("executes authorized local tsc via controlled subprocess and formats source, code, and config pointer transparently", async () => {
    const outer = makeTempDir("fasc-local-tsc-real-");
    const repoDir = path.join(outer, "repo");
    createTs5107Fixture(repoDir);
    // Real executable JS script invoked via controlled process.execPath
    installLocalFakeTsc(
      repoDir,
      "5.5.3",
      [
        'const fs = require("node:fs");',
        'const content = fs.readFileSync("src/index.ts", "utf8");',
        'if (content.includes("BROKEN")) {',
        '  console.log("src/index.ts(2,9): error TS2322: Type \'string\' is not assignable to type \'number\'.");',
        '  console.log("error TS5107: Option \'moduleResolution=node10\' is deprecated.");',
        '  process.exit(2);',
        '}',
        'process.exit(0);',
      ].join("\n"),
    );

    const app = createApplication({ storageMode: "memory" });
    try {
      // 1) Passing local TS 5.5.3 (eliminates builtin TS 6.x TS5107 false block when authorized)
      //    Without --allow-exec and no package.json, typecheck itself passes while overall decision stays honest inconclusive.
      const passMem = createMemoryIo();
      await runCli(
        ["node", "fasc", "verify", repoDir, "--allow-local-toolchain", "--typecheck-engine", "local"],
        app,
        passMem.io,
      );
      const passText = passMem.stdout.join("");
      expect(passText).toContain("typecheck: [PASSED]");
      expect(passText).toContain("source: local_tsc (typescript@5.5.3)");

      // 2) Failing local tsc reports file:line:col AND config-level TS5107 pointing to tsconfig.json without fabricated line
      fs.writeFileSync(
        path.join(repoDir, "src", "index.ts"),
        "export function add(a: number, b: number): number {\n  // BROKEN\n  return a + b;\n}\n",
        "utf8",
      );
      const failMem = createMemoryIo();
      const failExit = await runCli(
        ["node", "fasc", "verify", repoDir, "--allow-local-toolchain", "--typecheck-engine", "local"],
        app,
        failMem.io,
      );
      expect(failExit).toBe(1);
      const failText = failMem.stdout.join("");
      expect(failText).toContain("typecheck: [FAILED]");
      expect(failText).toContain("[local_tsc] TS2322 src/index.ts:2:9");
      expect(failText).toContain("[local_tsc] TS5107 tsconfig.json —");
      expect(failText).not.toMatch(/tsconfig\.json:\d+:\d+/);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("rejects node_modules/typescript/bin/tsc escaping trusted roots via realpath during both static probe and authorized execution with 0 spawn (R3-05)", async () => {
    const outer = makeTempDir("fasc-local-tsc-escape-");
    const repoDir = path.join(outer, "repo");
    const evilOutsideDir = path.join(outer, "outside-evil", "typescript");
    createTs5107Fixture(repoDir);
    installLocalFakeTsc(repoDir, "5.5.3", "process.exit(0);\n");
    fs.mkdirSync(path.join(evilOutsideDir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(evilOutsideDir, "package.json"), JSON.stringify({ name: "typescript", version: "5.5.3" }), "utf8");
    fs.writeFileSync(path.join(evilOutsideDir, "bin", "tsc"), "process.exit(0);\n", "utf8");

    const localTscAbs = path.resolve(repoDir, "node_modules", "typescript", "bin", "tsc");
    const localTsPkgAbs = path.resolve(repoDir, "node_modules", "typescript");
    const localTscReal = fs.realpathSync.native(localTscAbs);
    const localTsPkgReal = fs.realpathSync.native(localTsPkgAbs);
    const evilTscAbs = fs.realpathSync.native(path.join(evilOutsideDir, "bin", "tsc"));
    const evilTsPkgAbs = fs.realpathSync.native(evilOutsideDir);

    const originalRealpath = fs.realpathSync.native;
    vi.spyOn(fs.realpathSync, "native").mockImplementation((rawPath: fs.PathLike, options?: unknown) => {
      const resolvedLower = path.resolve(String(rawPath)).toLowerCase();
      if (
        resolvedLower === localTscAbs.toLowerCase() ||
        resolvedLower === localTscReal.toLowerCase()
      ) {
        return evilTscAbs;
      }
      if (
        resolvedLower === localTsPkgAbs.toLowerCase() ||
        resolvedLower === localTsPkgReal.toLowerCase()
      ) {
        return evilTsPkgAbs;
      }
      return originalRealpath(rawPath, options as Parameters<typeof originalRealpath>[1]);
    });

    let spawnCount = 0;
    const countingRunner: TsLocalCompilerProcessRunner = async () => {
      spawnCount += 1;
      return ok({
        exitCode: 0,
        signal: null,
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        terminationReason: "completed",
        durationMs: 1,
      });
    };

    const adapter = createTypeScriptLanguageAdapter({
      verification: { localCompilerRunner: countingRunner },
    });
    const projectUnit = {
      projectId: DEFAULT_PROJECT_ID,
      language: TYPESCRIPT_LANGUAGE_ID,
      ecosystem: "node" as const,
      rootPath: "." as const,
      sourceRoots: [mustPath("src")],
      configFiles: [mustPath("tsconfig.json")],
      manifestPath: null,
      graphGranularity: "file" as const,
      displayName: "repo",
      confidence: "high" as const,
    };

    try {
      // 1) Static probe must reject escaped local tsc (detected: false + explicit escape detail)
      const staticInfo = await adapter.verification.inspectLocalToolchainStatic?.({
        projectRootAbs: repoDir,
        projectUnit,
      });
      expect(staticInfo).toBeDefined();
      expect(staticInfo?.detected).toBe(false);
      expect(staticInfo?.detail).toMatch(/outside.*trusted|escape/i);
      expect(spawnCount).toBe(0);

      // 2) Authorized local typecheck execution must fail-closed with 0 spawn
      const execRes = await adapter.verification.collectTypeDiagnostics({
        workspaceRootAbs: repoDir,
        projectRootAbs: repoDir,
        projectUnit,
        timeoutMs: 15_000,
      });
      expect(execRes.ok).toBe(false);
      expect(spawnCount).toBe(0);
      if (!execRes.ok) {
        expect(execRes.error.code).toBe("TOOLCHAIN_UNAVAILABLE");
        expect(execRes.error.causeCode).toBe("SYMLINK_ESCAPE");
        expect(execRes.error.message).toMatch(/outside.*trusted|escape/i);
      }
    } finally {
      await adapter.dispose?.();
    }
  });
});
