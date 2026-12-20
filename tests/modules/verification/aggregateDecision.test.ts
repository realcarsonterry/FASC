import { describe, expect, it } from "vitest";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  STANDALONE_VERIFY_POLICY,
  aggregateVerificationDecision,
  isExecutableConfigAuthorized,
  isValidExecutionAuthorization,
} from "../../../src/modules/verification/public.js";
import type {
  GateStatus,
  VerificationDecision,
  VerificationGateId,
  VerificationGateReport,
  VerificationPolicy,
} from "../../../src/modules/verification/public.js";

const ALL_STATUSES: readonly GateStatus[] = [
  "passed",
  "failed",
  "skipped",
  "needs_approval",
  "inconclusive",
];

function makeGateReport(
  gateId: VerificationGateId,
  status: GateStatus,
): VerificationGateReport {
  return {
    gateId,
    status,
    reasonCode: status === "passed" ? "PASSED" : "GATE_UNEXPECTED_ERROR",
    summary: `${gateId} -> ${status}`,
    durationMs: 1,
    warnings: [],
    details:
      gateId === "typecheck"
        ? {
            kind: "typecheck",
            mode: "diff",
            baselineErrorCount: 0,
            candidateErrorCount: status === "failed" ? 1 : 0,
            preExistingErrorCount: 0,
            newErrorCount: status === "failed" ? 1 : 0,
            resolvedErrorCount: 0,
            newErrors: [],
            baselineDisclosed: false,
          }
        : gateId === "public_api"
          ? {
              kind: "public_api",
              mode: "diff",
              candidateExportCount: 1,
              scopeMode: null,
              coverage: null,
              uncoveredExports: [],
              added: [],
              removed: [],
              changed: [],
              compilerMismatch: null,
              incomparableReason: null,
              incomparableDetail: null,
            }
          : gateId === "architecture_fitness"
            ? {
                kind: "architecture_fitness",
                mode: "diff",
                baselineCycleCount: 0,
                candidateCycleCount: 0,
                cycleDelta: 0,
                netEscapeHatchDeltas: {
                  explicit_any: 0,
                  ts_ignore: 0,
                  ts_nocheck: 0,
                  ts_expect_error: 0,
                  eslint_disable: 0,
                  double_cast_unknown: 0,
                  empty_catch: 0,
                },
                violations: [],
              }
            : {
                kind: "project_tests",
              scriptPresent: true,
              testScript: "node --test",
              authorized: status !== "needs_approval",
              commandDisplay: "npm run test",
              exitCode: status === "passed" ? 0 : status === "failed" ? 1 : null,
              signal: null,
              terminationReason: status === "passed" || status === "failed" ? "completed" : null,
              timedOut: false,
              durationMs: 1,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutSummary: "",
              stderrSummary: "",
              environmentFingerprint: null,
            },
  };
}

function expectedDecisionForAllRequired(
  statuses: readonly GateStatus[],
): VerificationDecision {
  if (statuses.includes("failed")) {
    return "blocked";
  }
  if (statuses.includes("needs_approval")) {
    return "requires_human_approval";
  }
  if (statuses.includes("skipped") || statuses.includes("inconclusive")) {
    return "inconclusive";
  }
  return "safe_to_commit";
}

describe("verification/domain/aggregateVerificationDecision", () => {
  it("evaluates the complete 5x5x5x5 status combination matrix for all-required 4-gate policy", () => {
    let checked = 0;
    for (const s1 of ALL_STATUSES) {
      for (const s2 of ALL_STATUSES) {
        for (const s3 of ALL_STATUSES) {
          for (const s4 of ALL_STATUSES) {
            const result = aggregateVerificationDecision(DEFAULT_REFACTOR_VERIFICATION_POLICY, [
              makeGateReport("typecheck", s1),
              makeGateReport("public_api", s2),
              makeGateReport("architecture_fitness", s3),
              makeGateReport("project_tests", s4),
            ]);
            const expected = expectedDecisionForAllRequired([s1, s2, s3, s4]);
            expect(result.decision, `matrix(${s1}, ${s2}, ${s3}, ${s4})`).toBe(expected);
            if (s1 !== "passed" || s2 !== "passed" || s3 !== "passed" || s4 !== "passed") {
              expect(result.decision).not.toBe("safe_to_commit");
            }
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(625);
  });

  it("blocks even when a non-required (optional) gate fails", () => {
    const result = aggregateVerificationDecision(STANDALONE_VERIFY_POLICY, [
      makeGateReport("typecheck", "passed"),
      makeGateReport("public_api", "failed"),
      makeGateReport("project_tests", "passed"),
    ]);
    expect(result.decision).toBe("blocked");
    expect(result.blockingGates).toEqual(["public_api"]);
  });

  it("allows safe_to_commit when only an optional gate is skipped and records an honest caveat", () => {
    const result = aggregateVerificationDecision(STANDALONE_VERIFY_POLICY, [
      makeGateReport("typecheck", "passed"),
      makeGateReport("public_api", "skipped"),
      makeGateReport("project_tests", "passed"),
    ]);
    expect(result.decision).toBe("safe_to_commit");
    expect(result.optionalCaveats).toHaveLength(1);
    expect(result.optionalCaveats[0]).toContain("public_api");
  });

  it("returns inconclusive when a required gate report is missing or policy has zero required gates", () => {
    const missingGate = aggregateVerificationDecision(DEFAULT_REFACTOR_VERIFICATION_POLICY, [
      makeGateReport("typecheck", "passed"),
      makeGateReport("public_api", "passed"),
      makeGateReport("architecture_fitness", "passed"),
    ]);
    expect(missingGate.decision).toBe("inconclusive");
    expect(missingGate.inconclusiveOrMissingGates).toEqual(["project_tests"]);

    const zeroRequiredPolicy: VerificationPolicy = {
      ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
      gates: {
        typecheck: { enabled: true, required: false },
        public_api: { enabled: false, required: false },
        architecture_fitness: { enabled: false, required: false },
        external_checks: { enabled: false, required: false },
        project_tests: { enabled: false, required: false },
      },
    };
    const zeroRequired = aggregateVerificationDecision(zeroRequiredPolicy, [
      makeGateReport("typecheck", "passed"),
    ]);
    expect(zeroRequired.decision).toBe("inconclusive");
  });

  it("validates ExecutionAuthorization fail-closed", () => {
    expect(isValidExecutionAuthorization(undefined)).toBe(false);
    expect(
      isValidExecutionAuthorization({
        granted: true,
        scope: "project_test_execution",
        grantedBy: "   ",
      }),
    ).toBe(false);
    expect(
      isValidExecutionAuthorization({
        granted: true,
        scope: "project_test_execution",
        grantedBy: "cli:--allow-exec",
      }),
    ).toBe(true);
    expect(
      isValidExecutionAuthorization({
        granted: true,
        scope: "project_test_and_executable_config",
        grantedBy: "cli:--allow-exec",
      }),
    ).toBe(true);
    expect(
      isValidExecutionAuthorization({
        granted: true,
        scope: "executable_config_execution",
        grantedBy: "cli:--allow-config-exec",
      }),
    ).toBe(false);
  });

  it("enforces strict scope isolation and fail-closed allowlists for isExecutableConfigAuthorized", () => {
    expect(isExecutableConfigAuthorized(undefined, "depcruise")).toBe(false);
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "executable_config_execution",
          grantedBy: "   ",
        },
        "depcruise",
      ),
    ).toBe(false);
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "executable_config_execution",
          grantedBy: "cli:--allow-config-exec",
        },
        "   ",
      ),
    ).toBe(false);

    // project_test_execution must NEVER cross-authorize executable configs, even if an allowlist is attached
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "project_test_execution",
          grantedBy: "cli:--allow-exec",
        },
        "depcruise",
      ),
    ).toBe(false);
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "project_test_execution",
          grantedBy: "cli:--allow-exec",
          allowedExecutableConfigTools: ["depcruise"],
        },
        "depcruise",
      ),
    ).toBe(false);

    // Empty allowlist must fail-closed even under executable_config_execution
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "executable_config_execution",
          grantedBy: "cli:--allow-config-exec",
          allowedExecutableConfigTools: [],
        },
        "depcruise",
      ),
    ).toBe(false);

    // Explicit allowlist permits only listed tools
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "executable_config_execution",
          grantedBy: "cli:--allow-config-exec",
          allowedExecutableConfigTools: ["depcruise"],
        },
        "depcruise",
      ),
    ).toBe(true);
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "executable_config_execution",
          grantedBy: "cli:--allow-config-exec",
          allowedExecutableConfigTools: ["depcruise"],
        },
        "eslint",
      ),
    ).toBe(false);

    // Unconstrained executable_config_execution and combined scope authorize any non-empty toolId
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "executable_config_execution",
          grantedBy: "cli:--allow-config-exec",
        },
        "depcruise",
      ),
    ).toBe(true);
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "project_test_and_executable_config",
          grantedBy: "cli:--allow-all",
          allowedExecutableConfigTools: ["depcruise"],
        },
        "depcruise",
      ),
    ).toBe(true);
    expect(
      isExecutableConfigAuthorized(
        {
          granted: true,
          scope: "project_test_and_executable_config",
          grantedBy: "cli:--allow-all",
          allowedExecutableConfigTools: ["depcruise"],
        },
        "knip",
      ),
    ).toBe(false);
  });
});
