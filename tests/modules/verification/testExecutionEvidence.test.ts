import { describe, expect, it } from "vitest";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY as defaults, runVerificationPipeline }
  from "../../../src/modules/verification/public.js";
import { ok } from "../../../src/shared/result.js";
import { sanitizeVerificationReport } from "../../../src/workflows/evidence/verificationSanitizer.js";

const disabled = { enabled: false, required: false };
const tap = "# tests 2\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0";
const json = '{"numTotalTests":2,"numPassedTests":1,"numFailedTests":0,"numPendingTests":1}';
const go = (action: string, name?: string) => JSON.stringify({ Action: action, Package: "demo", Test: name });
type Mode = "normal" | "strict" | "lock_behavior" | "application";

async function verify(stdout: string, mode: Mode = "strict", options: {
  stderr?: string; truncated?: boolean; code?: number; real?: boolean;
} = {}) {
  const truncated = options.truncated ?? false;
  const args = options.real ? ["--eval", "require('node:test').skip('skipped', () => {})"] : [];
  const report = await runVerificationPipeline({
    workspacePath: process.cwd(),
    testProvenanceContext: { candidateFingerprint: "r4.6" },
    policy: {
      ...defaults,
      publicApi: mode === "application"
        ? { ...defaults.publicApi, applicationAlternativeVerification: "project_tests" } : defaults.publicApi,
      gates: { ...defaults.gates, public_api: disabled, architecture_fitness: disabled,
        external_checks: disabled, typecheck: disabled },
    },
    policyResolutionOptions: {
      mode: mode === "lock_behavior" ? mode : "refactor", requireFullToolchain: mode === "strict",
    },
    authorization: { granted: true, grantedBy: "tests", scope: "project_test_execution", reason: "R4.6" },
    testCommandResolver: ({ projectRootAbs }) => ({ kind: "command", spec: {
      command: process.execPath, args, display: "test", runnerLabel: "test", cwdAbs: projectRootAbs,
    } }),
    ...(options.real ? {} : { processRunner: { run: async () => ok({
      stdout, stderr: options.stderr ?? "", stdoutTruncated: truncated, stderrTruncated: false,
      outputTruncated: truncated, exitCode: options.code ?? 0, signal: null, timedOut: false,
      aborted: false, terminationReason: "completed" as const, durationMs: 10,
    }) } }),
  });
  return sanitizeVerificationReport(report);
}

describe("R4.6 project test evidence", () => {
  it.each([
    "# tests 0\n# pass 0\n# fail 0\n# skipped 0", tap.replace("# pass 1", "# pass 0").replace("skipped 1", "skipped 2"),
    "Ran 0 tests in 0.001s\n\nOK", "Ran 1 test in 0.001s\n\nOK (skipped=1)",
    "no tests ran in 0.01s", "=== 2 skipped in 0.09s ===", "? demo [no test files]",
    go("skip"), go("skip", "TestA") + "\n" + go("pass"), "No tests found, exiting with code 0",
    "Tests  2 skipped (2)", "Tests: 2 todo, 2 total", "==== no tests ran in 0.02s ====",
  ])("blocks zero or all skipped even in compatibility mode %s", async stdout => {
    const result = await verify(stdout, "normal");
    expect(result.decision).not.toBe("safe_to_commit");
    expect(result.gates[0]).toMatchObject({ reasonCode: "NO_TESTS_EXECUTED",
      details: { executionEvidence: { executedTests: 0 } } });
  });
  it.each(["strict", "lock_behavior", "application"] as const)("requires evidence for %s", async mode => {
    const result = await verify("build finished", mode);
    expect(result.decision).toBe("inconclusive");
    expect(result.gates[0]?.reasonCode).toBe("TEST_COUNT_UNVERIFIED");
  });
  it.each([
    "Tests  1 passed | 1 skipped (2)", "Tests: 1 skipped, 1 passed, 2 total",
    tap, tap.replaceAll("#", "ℹ"), "1 passed, 1 skipped in 0.01s", json,
    go("pass", "TestX") + "\n" + go("skip", "TestY") + "\n" + go("pass"),
  ])("records counts from fresh output %s", async stdout => {
    const result = await verify(stdout);
    expect(result.decision).toBe("safe_to_commit");
    expect(result.gates[0]?.details).toMatchObject({ executionEvidence:
      { executedTests: 1, passedTests: 1, skippedTests: 1, failedTests: 0 } });
  });
  it("reads unittest summaries on stderr", async () => {
    const result = await verify("", "strict", { stderr: "Ran 2 tests in 0.04s\n\nOK (skipped=1)" });
    expect(result.gates[0]?.details).toMatchObject({ executionEvidence: { executedTests: 1 } });
  });
  it.each([go("pass", "TestNoPackageEnd"), json.slice(0, -1), json.replace("Tests\":2", "Tests\":3"), tap + "\n" + tap])(
    "rejects malformed or ambiguous reports %s", async stdout => {
      expect((await verify(stdout)).gates[0]?.reasonCode).toBe("TEST_REPORT_INVALID");
    });
  it("does not trust truncated evidence", async () => {
    expect((await verify(tap, "strict", { truncated: true })).decision).toBe("inconclusive");
  });
  it("retains process failure priority", async () => {
    expect((await verify(tap, "strict", { code: 2 })).gates[0]?.reasonCode).toBe("TEST_EXIT_NON_ZERO");
  });
  it("rejects failures hidden by zero exit", async () => {
    expect((await verify("1 failed, 1 passed in 0.02s")).decision).toBe("blocked");
  });
  it("discloses compatibility fallback", async () => {
    const result = await verify("no summary", "normal");
    expect(result.decision).toBe("safe_to_commit");
    expect(result.gates[0]?.details).toMatchObject({ executionEvidence:
      { evidenceKind: "exit_code_only", executedTests: null } });
    expect(result.limitations.join(" ")).toContain("TEST_COUNT_UNVERIFIED");
  });
  it("observes a real node:test run with only skipped tests", async () => {
    expect((await verify("", "strict", { real: true })).gates[0]?.reasonCode).toBe("NO_TESTS_EXECUTED");
  });
});
