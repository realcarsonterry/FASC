import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTypeScriptVerificationSupport,
} from "../../../src/languages/typescript/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  runProjectTestGate,
} from "../../../src/modules/verification/public.js";
import type {
  ExecutionAuthorization,
  ProcessRunnerPort,
  ProjectTestCommandResolverPort,
} from "../../../src/modules/verification/public.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";

const tempDirs: string[] = [];

function createDefaultTsUnit(): ProjectUnitDescriptor {
  const id = formatProjectUnitId({ languageId: TYPESCRIPT_LANGUAGE_ID, rootPath: "." });
  if (!id.ok) {
    throw new Error(id.error.message);
  }
  return {
    projectId: id.value,
    language: TYPESCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    displayName: "TypeScript (root)",
    rootPath: ".",
    configFiles: [],
    sourceRoots: ["."],
    manifestPath: null,
    graphGranularity: "file",
  };
}

const DEFAULT_TS_UNIT = createDefaultTsUnit();
const defaultTsVerification = createTypeScriptVerificationSupport();
const defaultTsResolver: ProjectTestCommandResolverPort = ({ workspaceRootAbs, projectRootAbs }) =>
  defaultTsVerification.resolveTestCommand({
    workspaceRootAbs,
    projectRootAbs,
    projectUnit: DEFAULT_TS_UNIT,
  });

function createTempWorkspace(pkgJsonContent?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-verify-gate-"));
  tempDirs.push(dir);
  if (pkgJsonContent !== undefined) {
    fs.writeFileSync(path.join(dir, "package.json"), pkgJsonContent, "utf8");
  }
  return dir;
}

const VALID_AUTH: ExecutionAuthorization = {
  granted: true,
  scope: "project_test_execution",
  grantedBy: "vitest-runner",
  reason: "Automated verification test",
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("verification/gates/projectTestGate", () => {
  it("returns skipped when workspace has no package.json, no scripts.test, or npm default placeholder", async () => {
    const noPkgDir = createTempWorkspace();
    const noPkgReport = await runProjectTestGate({
      workspacePath: noPkgDir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
    });
    expect(noPkgReport.status).toBe("skipped");
    expect(noPkgReport.reasonCode).toBe("NO_TEST_RUNNER");

    const noScriptDir = createTempWorkspace(JSON.stringify({ name: "empty", scripts: {} }));
    const noScriptReport = await runProjectTestGate({
      workspacePath: noScriptDir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
    });
    expect(noScriptReport.status).toBe("skipped");
    expect(noScriptReport.reasonCode).toBe("NO_TEST_RUNNER");

    const placeholderDir = createTempWorkspace(
      JSON.stringify({
        name: "placeholder",
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
    );
    const placeholderReport = await runProjectTestGate({
      workspacePath: placeholderDir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
    });
    expect(placeholderReport.status).toBe("skipped");
    expect(placeholderReport.reasonCode).toBe("DEFAULT_PLACEHOLDER");
  });

  it("returns inconclusive on malformed package.json", async () => {
    const dir = createTempWorkspace("{ not valid json");
    const report = await runProjectTestGate({
      workspacePath: dir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
    });
    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("INVALID_PROJECT_MANIFEST");
  });

  it("returns needs_approval without executing any subprocess when authorization is missing or invalid", async () => {
    const dir = createTempWorkspace(
      JSON.stringify({ name: "guarded", scripts: { test: 'node -e "process.exit(0)"' } }),
    );
    const runnerSpy: ProcessRunnerPort = {
      run: vi.fn(),
    };

    const unauthReport = await runProjectTestGate({
      workspacePath: dir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      processRunner: runnerSpy,
    });
    expect(unauthReport.status).toBe("needs_approval");
    expect(unauthReport.reasonCode).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
    expect(unauthReport.summary).toContain("--allow-exec");
    expect(runnerSpy.run).not.toHaveBeenCalled();

    const emptyGrantorReport = await runProjectTestGate({
      workspacePath: dir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: {
        granted: true,
        scope: "project_test_execution",
        grantedBy: "   ",
      },
      processRunner: runnerSpy,
    });
    expect(emptyGrantorReport.status).toBe("needs_approval");
    expect(runnerSpy.run).not.toHaveBeenCalled();
  });

  it("executes authorized passing and failing test scripts cleanly and records execution metadata", async () => {
    const passDir = createTempWorkspace(
      JSON.stringify({
        name: "passing-pkg",
        scripts: { test: "node -e \"console.log('TEST_OK_MARKER:' + process.env.CUSTOM_FLAG)\"" },
      }),
    );

    const passReport = await runProjectTestGate({
      workspacePath: passDir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
      envOverrides: { CUSTOM_FLAG: "enabled-123" },
    });

    expect(passReport.status).toBe("passed");
    expect(passReport.reasonCode).toBe("PASSED");
    expect(passReport.details.kind).toBe("project_tests");
    if (passReport.details.kind === "project_tests") {
      expect(passReport.details.authorized).toBe(true);
      expect(passReport.details.commandDisplay).toBe("npm run test");
      expect(passReport.details.exitCode).toBe(0);
      expect(passReport.details.durationMs).not.toBeNull();
      expect(passReport.details.stdoutSummary).toContain("TEST_OK_MARKER:enabled-123");
      expect(passReport.details.environmentFingerprint?.overrideEnvKeys).toContain("CUSTOM_FLAG");
    }

    const failDir = createTempWorkspace(
      JSON.stringify({
        name: "failing-pkg",
        scripts: { test: "node -e \"console.error('ASSERT_BOOM'); process.exit(3)\"" },
      }),
    );

    const failReport = await runProjectTestGate({
      workspacePath: failDir,
      testCommandResolver: defaultTsResolver,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
    });

    expect(failReport.status).toBe("failed");
    expect(failReport.reasonCode).toBe("TEST_EXIT_NON_ZERO");
    if (failReport.details.kind === "project_tests") {
      expect(failReport.details.exitCode).toBe(3);
      expect(failReport.details.stderrSummary).toContain("ASSERT_BOOM");
    }
  }, 30_000);

  it("enforces timeout and kills lingering test processes cleanly", async () => {
    const timeoutDir = createTempWorkspace(
      JSON.stringify({
        name: "timeout-pkg",
        scripts: { test: 'node -e "setInterval(() => {}, 1000)"' },
      }),
    );

    const report = await runProjectTestGate({
      workspacePath: timeoutDir,
      testCommandResolver: defaultTsResolver,
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
        timeoutMs: 1_500,
      },
      authorization: VALID_AUTH,
    });

    expect(report.status).toBe("failed");
    expect(report.reasonCode).toBe("TEST_TIMEOUT");
    if (report.details.kind === "project_tests") {
      expect(report.details.timedOut).toBe(true);
      expect(report.details.terminationReason).toBe("timed_out");
    }
  }, 20_000);

  it("truncates massive test stdout without polluting parent process stdout", async () => {
    const noisyDir = createTempWorkspace(
      JSON.stringify({
        name: "noisy-pkg",
        scripts: {
          test: "node -e \"process.stdout.write('NOISY_CHUNK_'.repeat(30000))\"",
        },
      }),
    );

    let capturedParentStdout = "";
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      capturedParentStdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    try {
      const report = await runProjectTestGate({
        workspacePath: noisyDir,
        testCommandResolver: defaultTsResolver,
        policy: {
          timeoutMs: 15_000,
          maxStdoutBytes: 8 * 1024,
          maxStderrBytes: 8 * 1024,
          summaryMaxChars: 500,
        },
        authorization: VALID_AUTH,
      });

      expect(report.status).toBe("passed");
      expect(capturedParentStdout).not.toContain("NOISY_CHUNK_");
      expect(report.warnings.some((w) => w.includes("truncated"))).toBe(true);
      if (report.details.kind === "project_tests") {
        expect(report.details.stdoutTruncated).toBe(true);
        expect(report.details.stdoutSummary.length).toBeLessThanOrEqual(520);
        expect(report.details.stdoutSummary).toContain("...[truncated]");
      }
    } finally {
      stdoutSpy.mockRestore();
    }
  }, 20_000);

  it("returns TEST_RUNNER_UNAVAILABLE when npm command resolver finds no safe runner", async () => {
    const dir = createTempWorkspace(
      JSON.stringify({ name: "no-npm", scripts: { test: "node --test" } }),
    );
    const unavailableSupport = createTypeScriptVerificationSupport({
      resolveNpmCommand: () => null,
    });
    const report = await runProjectTestGate({
      workspacePath: dir,
      testCommandResolver: ({ workspaceRootAbs, projectRootAbs }) =>
        unavailableSupport.resolveTestCommand({
          workspaceRootAbs,
          projectRootAbs,
          projectUnit: DEFAULT_TS_UNIT,
        }),
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
    });
    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("TEST_RUNNER_UNAVAILABLE");
  });
});
