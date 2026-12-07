import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ARCHITECTURE_FITNESS_POLICY,
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  evaluateArchitectureFitnessDiff,
  runProjectTestGate,
} from "../../../src/modules/verification/public.js";
import type {
  ExecutionAuthorization,
  ProcessRunnerPort,
  VerificationArchitectureFitnessSnapshot,
} from "../../../src/modules/verification/public.js";
import { createProjectRootPath } from "../../../src/shared/languageId.js";
import type { ProjectRootPath } from "../../../src/shared/languageId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function wp(raw: string): WorkspacePath {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid workspace path: ${raw}`);
  }
  return parsed.value;
}

function prp(raw: string): ProjectRootPath {
  const parsed = createProjectRootPath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid project root path: ${raw}`);
  }
  return parsed.value;
}

const VALID_AUTH: ExecutionAuthorization = {
  granted: true,
  scope: "project_test_execution",
  grantedBy: "vitest-multilang",
};

const isPythonTestFile = (filePath: WorkspacePath): boolean =>
  /(?:^|\/)tests\/.+\.py$/i.test(filePath) || /(?:^|\/)test_[^/]+\.py$/i.test(filePath);

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("verification multilanguage fitness anti-cheat & subproject test gate", () => {
  it("blocks Python py_type_ignore and py_noqa escape hatches by category:rawKind in both refactor and lock_behavior modes", () => {
    const baseline: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [
        {
          file: wp("services/billing.py"),
          effectiveLines: 60,
          maxFunctionLines: 20,
          maxFunctionLinesName: "charge",
          maxFunctionLinesLine: 5,
          maxCyclomaticComplexity: 4,
          maxComplexityFunctionName: "charge",
          maxComplexityFunctionLine: 5,
        },
      ],
    };

    const refactorCheat: VerificationArchitectureFitnessSnapshot = {
      ...baseline,
      escapeHatches: [
        {
          category: "checker_suppression",
          rawKind: "py_type_ignore",
          file: wp("services/billing.py"),
          position: { line: 12, column: 20 },
          detail: "# type: ignore",
        },
        {
          category: "linter_suppression",
          rawKind: "py_noqa",
          file: wp("services/billing.py"),
          position: { line: 18, column: 24 },
          detail: "# noqa: E501",
        },
      ],
    };

    const refactorDiff = evaluateArchitectureFitnessDiff(baseline, refactorCheat, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      mode: "refactor",
      touchedFiles: [wp("services/billing.py")],
      isTestFilePath: isPythonTestFile,
    });
    expect(refactorDiff.passed).toBe(false);
    expect(refactorDiff.primaryReasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
    expect(refactorDiff.netEscapeHatchDeltas["checker_suppression:py_type_ignore"]).toBe(1);
    expect(refactorDiff.netEscapeHatchDeltas["linter_suppression:py_noqa"]).toBe(1);
    expect(refactorDiff.violations).toHaveLength(2);

    const lockBehaviorCheat: VerificationArchitectureFitnessSnapshot = {
      ...baseline,
      escapeHatches: [
        {
          category: "checker_suppression",
          rawKind: "py_type_ignore",
          file: wp("tests/test_billing.py"),
          position: { line: 4, column: 10 },
          detail: "# type: ignore",
        },
        {
          category: "linter_suppression",
          rawKind: "py_noqa",
          file: wp("tests/test_billing.py"),
          position: { line: 7, column: 12 },
          detail: "# noqa",
        },
      ],
    };

    const lockDiff = evaluateArchitectureFitnessDiff(baseline, lockBehaviorCheat, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      mode: "lock_behavior",
      touchedFiles: [wp("tests/test_billing.py")],
      isTestFilePath: isPythonTestFile,
    });
    expect(lockDiff.passed).toBe(false);
    expect(lockDiff.primaryReasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
    expect(lockDiff.netEscapeHatchDeltas["checker_suppression:py_type_ignore"]).toBe(1);
    expect(lockDiff.netEscapeHatchDeltas["linter_suppression:py_noqa"]).toBe(1);
  });

  it("executes custom testCommandResolver under subproject projectRootPath cwd and rejects out-of-bounds projectRootPath", async () => {
    const repoRoot = createTempDir("fasc-subproj-testgate-");
    const subProjectDir = path.join(repoRoot, "services", "py-api");
    fs.mkdirSync(subProjectDir, { recursive: true });
    fs.writeFileSync(path.join(subProjectDir, "marker.txt"), "SUBPROJECT_CWD_MARKER", "utf8");

    const observed: { cwd?: string; projectRootAbs?: string } = {};
    const report = await runProjectTestGate({
      workspacePath: repoRoot,
      projectRootPath: prp("services/py-api"),
      testCommandResolver: ({ projectRootAbs }) => {
        observed.projectRootAbs = projectRootAbs;
        return {
          kind: "command",
          spec: {
            command: process.execPath,
            args: [
              "-e",
              "const fs = require('node:fs'); console.log(fs.readFileSync('marker.txt', 'utf8') + '|' + process.cwd());",
            ],
            display: "pytest -q (simulated via node)",
            cwdAbs: projectRootAbs,
            runnerLabel: "pytest -q",
          },
        };
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
    });

    expect(observed.projectRootAbs).toBe(fs.realpathSync.native(subProjectDir));
    expect(report.status).toBe("passed");
    expect(report.reasonCode).toBe("PASSED");
    if (report.details.kind === "project_tests") {
      expect(report.details.commandDisplay).toBe("pytest -q (simulated via node)");
      expect(report.details.stdoutSummary).toContain("SUBPROJECT_CWD_MARKER");
      expect(report.details.stdoutSummary).toContain("<workspace>");
      expect(report.details.stdoutSummary).not.toContain(repoRoot);
    }

    const runnerSpy: ProcessRunnerPort = { run: vi.fn() };
    const escapedReport = await runProjectTestGate({
      workspacePath: repoRoot,
      projectRootPath: "../outside" as ProjectRootPath,
      testCommandResolver: () => ({
        kind: "skipped",
        reasonCode: "NO_TEST_RUNNER",
        message: "Should not be invoked on boundary failure.",
      }),
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.projectTests,
      authorization: VALID_AUTH,
      processRunner: runnerSpy,
    });
    expect(escapedReport.status).toBe("inconclusive");
    expect(escapedReport.reasonCode).toBe("WORKSPACE_BOUNDARY_ERROR");
    expect(runnerSpy.run).not.toHaveBeenCalled();
  });
});
