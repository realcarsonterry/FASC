import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  ExternalDiagnosticItem,
  ExternalDiagnosticRunResult,
  LanguageCapabilityMatrix,
  RuntimeToolchainAvailability,
} from "../../../src/languages/contracts/public.js";
import {
  DEFAULT_EXTERNAL_CHECKS_POLICY,
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  buildActionableFeedback,
  diffExternalDiagnostics,
  resolveEffectiveVerificationPolicy,
  runExternalChecksGate,
  runVerificationPipeline,
} from "../../../src/modules/verification/public.js";
import type {
  VerificationArchitectureFitnessSnapshot,
  VerificationDiagnosticsSnapshot,
  VerificationExternalChecksSnapshot,
  VerificationPublicApiSnapshot,
} from "../../../src/modules/verification/public.js";
import { createLanguageId, formatProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const FIXTURE_DIR = path.resolve(process.cwd(), "fixtures/messy-monolith");

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const TS_LANG = (() => {
  const res = createLanguageId("typescript");
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
})();

const TS_PROJECT_ID = (() => {
  const res = formatProjectUnitId({ languageId: TS_LANG, rootPath: "." });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
})();

function makeDiag(overrides: Partial<ExternalDiagnosticItem> = {}): ExternalDiagnosticItem {
  return {
    tool: "oxlint",
    category: "lint",
    ruleId: "complexity",
    severity: "warning",
    file: wp("src/service.ts"),
    line: 42,
    column: 3,
    message: "Function handleOrder has a complexity of 18 (max 15).",
    ...overrides,
  };
}

function makeRun(
  tool: string,
  diagnostics: readonly ExternalDiagnosticItem[],
  category: ExternalDiagnosticRunResult["category"] = "lint",
): ExternalDiagnosticRunResult {
  return {
    tool,
    toolVersion: "0.15.0",
    category,
    trustLevel: "static_binary_data_config",
    durationMs: 12,
    truncated: false,
    diagnostics,
    summary: {
      total: diagnostics.length,
      errorCount: diagnostics.filter((d) => d.severity === "error").length,
      warningCount: diagnostics.filter((d) => d.severity === "warning").length,
      infoCount: diagnostics.filter((d) => d.severity === "info").length,
    },
    limitations: [],
  };
}

function makeCleanCoreSnapshots(): {
  readonly diagnostics: VerificationDiagnosticsSnapshot;
  readonly api: VerificationPublicApiSnapshot;
  readonly fitness: VerificationArchitectureFitnessSnapshot;
} {
  return {
    diagnostics: {
      languageId: TS_LANG,
      projectId: TS_PROJECT_ID,
      analyzer: { name: "typescript", version: "5.8.0" },
      summary: { total: 0, errorCount: 0, warningCount: 0, suggestionCount: 0, messageCount: 0 },
      diagnostics: [],
    },
    api: {
      schemaVersion: "3.0",
      identityVersion: "ts-identity-1.0",
      scopeFingerprint: "ts-scope-fp-1",
      languageId: TS_LANG,
      entryFiles: [wp("src/index.ts")],
      scope: {
        projectId: TS_PROJECT_ID,
        mode: "auto",
        logicalEntries: ["."],
        entryFiles: [wp("src/index.ts")],
        buildConditionFingerprint: "explicit-entries",
      },
      coverage: { protectedCount: 0, limitations: [] },
      analyzer: { name: "typescript", version: "5.8.0" },
      configFingerprint: { hash: "fp-ts", options: {} },
      exportCount: 0,
      exports: [],
    },
    fitness: { cycleCount: 0, cycles: [], escapeHatches: [], fileComplexity: [] },
  };
}

describe("verification/externalChecksGate & externalDiagnosticDiff", () => {
  it("tolerates ±30 line shifts and numeric metric changes (18 -> 16) with 0 net-new violations", () => {
    const baseline = [
      makeRun("oxlint", [
        makeDiag({ line: 20, message: "Function handleOrder has a complexity of 18 (max 15)." }),
        makeDiag({ line: 80, ruleId: "no-unused-vars", message: "'legacy' is defined at line 80 but never used." }),
      ]),
    ];
    const candidate = [
      makeRun("oxlint", [
        makeDiag({ line: 50, message: "Function handleOrder has a complexity of 16 (max 15)." }),
        makeDiag({ line: 110, ruleId: "no-unused-vars", message: "'legacy' is defined at line 110 but never used." }),
      ]),
    ];

    const diff = diffExternalDiagnostics(baseline, candidate, DEFAULT_EXTERNAL_CHECKS_POLICY);
    expect(diff.passed).toBe(true);
    expect(diff.totalNetNewCount).toBe(0);
    expect(diff.byCategory.lint).toEqual({ baselineCount: 2, candidateCount: 2, netNewCount: 0 });
  });

  it("blocks 1 net-new violation of an existing rule and emits file:line:ruleId actionableFeedback", async () => {
    const existing = makeDiag({ line: 15, ruleId: "no-console", message: "Unexpected console statement." });
    const added = makeDiag({ line: 92, ruleId: "no-console", message: "Unexpected console statement." });
    const baseSnap: VerificationExternalChecksSnapshot = {
      runs: [makeRun("oxlint", [existing])],
      skippedTools: [],
      warnings: [],
      limitations: [],
    };
    const candSnap: VerificationExternalChecksSnapshot = {
      runs: [makeRun("oxlint", [{ ...existing, line: 45 }, added])],
      skippedTools: [],
      warnings: [],
      limitations: [],
    };

    const report = await runExternalChecksGate({
      provider: {
        collectBaseline: () => ok(baseSnap),
        collectCandidate: () => ok(candSnap),
      },
      policy: DEFAULT_EXTERNAL_CHECKS_POLICY,
    });

    expect(report.status).toBe("failed");
    expect(report.reasonCode).toBe("NEW_EXTERNAL_CHECK_VIOLATIONS");
    expect(report.details.kind).toBe("external_checks");
    if (report.details.kind === "external_checks") {
      expect(report.details.netNewCount).toBe(1);
      expect(report.details.netNewViolations[0]?.line).toBe(92);
    }
    const feedback = buildActionableFeedback([report]);
    expect(feedback).toHaveLength(1);
    expect(feedback[0]?.gateId).toBe("external_checks");
    expect(feedback[0]?.file).toBe(wp("src/service.ts"));
    expect(feedback[0]?.line).toBe(92);
    expect(feedback[0]?.message).toContain("src/service.ts:92:no-console");
  });

  it("returns skipped(TOOL_NOT_AVAILABLE) when provider is absent or all tools unavailable without blocking safe_to_commit", async () => {
    const core = makeCleanCoreSnapshots();
    const report = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        gates: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
          project_tests: { enabled: false, required: false },
        },
      },
      typeDiagnosticsProvider: {
        collectBaseline: () => ok(core.diagnostics),
        collectCandidate: () => ok(core.diagnostics),
      },
      publicApiProvider: {
        captureBaseline: () => ok(core.api),
        captureCandidate: () => ok(core.api),
      },
      architectureFitnessProvider: {
        captureBaseline: () => ok(core.fitness),
        captureCandidate: () => ok(core.fitness),
      },
    });

    expect(report.decision).toBe("safe_to_commit");
    expect(report.gates.map((g) => g.gateId)).toEqual([
      "typecheck",
      "public_api",
      "architecture_fitness",
      "external_checks",
    ]);
    const extGate = report.gates.find((g) => g.gateId === "external_checks");
    expect(extGate?.status).toBe("skipped");
    expect(extGate?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
  });

  it("propagates partial-skip unauthorized .cjs limitations to top-level VerificationReport.limitations even when gate passes", async () => {
    const core = makeCleanCoreSnapshots();
    const snap: VerificationExternalChecksSnapshot = {
      runs: [makeRun("oxlint", [])],
      skippedTools: [
        {
          toolId: "depcruise",
          category: "architecture_rule",
          trustLevel: "executable_repo_config",
          reasonCode: "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED",
          detail: "Executable config .dependency-cruiser.cjs skipped without authorization.",
        },
      ],
      warnings: ["Skipped depcruise due to missing executable_config_execution authorization."],
      limitations: ["EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED: .dependency-cruiser.cjs was not executed."],
    };

    const report = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        gates: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
          project_tests: { enabled: false, required: false },
        },
      },
      typeDiagnosticsProvider: {
        collectBaseline: () => ok(core.diagnostics),
        collectCandidate: () => ok(core.diagnostics),
      },
      publicApiProvider: {
        captureBaseline: () => ok(core.api),
        captureCandidate: () => ok(core.api),
      },
      architectureFitnessProvider: {
        captureBaseline: () => ok(core.fitness),
        captureCandidate: () => ok(core.fitness),
      },
      externalChecksProvider: {
        collectBaseline: () => ok(snap),
        collectCandidate: () => ok(snap),
      },
    });

    expect(report.decision).toBe("safe_to_commit");
    const extGate = report.gates.find((g) => g.gateId === "external_checks");
    expect(extGate?.status).toBe("passed");
    expect(
      report.limitations.some((item) => item.includes("EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED")),
    ).toBe(true);
    expect(report.limitations.some((item) => item.includes(".dependency-cruiser.cjs"))).toBe(true);
  });

  it("returns skipped(EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED) when all detected tools require executable config auth", async () => {
    const authOnlySnap: VerificationExternalChecksSnapshot = {
      runs: [],
      skippedTools: [
        {
          toolId: "depcruise",
          category: "architecture_rule",
          trustLevel: "executable_repo_config",
          reasonCode: "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED",
          detail: ".dependency-cruiser.cjs requires explicit executable_config_execution authorization.",
        },
      ],
      warnings: [],
      limitations: [],
    };

    const report = await runExternalChecksGate({
      provider: {
        collectBaseline: () => ok(authOnlySnap),
        collectCandidate: () => ok(authOnlySnap),
      },
      policy: DEFAULT_EXTERNAL_CHECKS_POLICY,
    });

    expect(report.status).toBe("skipped");
    expect(report.reasonCode).toBe("EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED");
    expect(report.details.kind).toBe("external_checks");
    if (report.details.kind === "external_checks") {
      expect(report.details.limitations.some((l) => l.includes("depcruise"))).toBe(true);
    }
  });

  it("never escalates optional external_checks under requireFullToolchain=true and places external_checks before project_tests", async () => {
    const matrix: LanguageCapabilityMatrix = {
      languageId: TS_LANG,
      displayName: "TypeScript",
      graphGranularity: "file",
      typecheckSource: "builtin_session",
      capabilities: {
        dependency_graph: { id: "dependency_graph", status: "supported", executionTier: "tier0_static" },
        symbols_and_references: { id: "symbols_and_references", status: "supported", executionTier: "tier0_static" },
        refactor_slice: { id: "refactor_slice", status: "supported", executionTier: "tier0_static" },
        verified_patch: { id: "verified_patch", status: "supported", executionTier: "tier0_static" },
        native_move_symbol: { id: "native_move_symbol", status: "supported", executionTier: "tier0_static" },
        native_rename_symbol: { id: "native_rename_symbol", status: "supported", executionTier: "tier0_static" },
        gate_typecheck: { id: "gate_typecheck", status: "supported", executionTier: "tier0_static" },
        gate_public_api: { id: "gate_public_api", status: "supported", executionTier: "tier0_static" },
        gate_architecture_fitness: { id: "gate_architecture_fitness", status: "supported", executionTier: "tier0_static" },
        gate_project_tests: { id: "gate_project_tests", status: "requires_toolchain", executionTier: "tier1_exec", requiredTools: ["node"] },
        gate_external_checks: { id: "gate_external_checks", status: "unsupported", executionTier: "tier1_exec" },
        dead_code_analysis: { id: "dead_code_analysis", status: "unsupported", executionTier: "tier1_exec" },
      },
    };
    const availability: RuntimeToolchainAvailability = {
      typecheck: { available: true, toolName: "tsc", version: "5.8.0", detail: "ok" },
      projectTests: { available: true, toolName: "node", version: "22.0.0", detail: "ok" },
    };

    const resolved = resolveEffectiveVerificationPolicy(
      DEFAULT_REFACTOR_VERIFICATION_POLICY,
      matrix,
      availability,
      { mode: "refactor", requireFullToolchain: true },
    );

    expect(resolved.effectivePolicy.gates.external_checks).toEqual({
      enabled: true,
      required: false,
    });

    const core = makeCleanCoreSnapshots();
    const pipelineReport = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY,
      typeDiagnosticsProvider: {
        collectBaseline: () => ok(core.diagnostics),
        collectCandidate: () => ok(core.diagnostics),
      },
      publicApiProvider: {
        captureBaseline: () => ok(core.api),
        captureCandidate: () => ok(core.api),
      },
      architectureFitnessProvider: {
        captureBaseline: () => ok(core.fitness),
        captureCandidate: () => ok(core.fitness),
      },
      testCommandResolver: () => ({
        kind: "skipped",
        reasonCode: "NO_TEST_RUNNER",
        message: "No tests configured.",
      }),
    });

    expect(pipelineReport.gates.map((g) => g.gateId)).toEqual([
      "typecheck",
      "public_api",
      "architecture_fitness",
      "external_checks",
      "project_tests",
    ]);
  });
});
