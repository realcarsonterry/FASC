import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  LanguageCapabilityMatrix,
  RuntimeToolchainAvailability,
} from "../../../src/languages/contracts/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  resolveEffectiveVerificationPolicy,
  runVerificationPipeline,
} from "../../../src/modules/verification/public.js";
import type {
  VerificationArchitectureFitnessSnapshot,
  VerificationPublicApiSnapshot,
} from "../../../src/modules/verification/public.js";
import { createLanguageId, formatProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const FIXTURE_DIR = path.resolve(process.cwd(), "fixtures/messy-monolith");

const PYTHON_LANGUAGE_ID = (() => {
  const res = createLanguageId("python");
  if (!res.ok) {
    throw new Error(res.error.message);
  }
  return res.value;
})();

const PYTHON_PROJECT_ID = (() => {
  const res = formatProjectUnitId({ languageId: PYTHON_LANGUAGE_ID, rootPath: "." });
  if (!res.ok) {
    throw new Error(res.error.message);
  }
  return res.value;
})();

function makePythonMatrix(overrides?: {
  readonly publicApiStatus?: "supported" | "partial" | "unsupported";
}): LanguageCapabilityMatrix {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    displayName: "Python",
    graphGranularity: "file",
    typecheckSource: "external_toolchain",
    capabilities: {
      dependency_graph: {
        id: "dependency_graph",
        status: "supported",
        executionTier: "tier0_static",
      },
      symbols_and_references: {
        id: "symbols_and_references",
        status: "partial",
        executionTier: "tier0_static",
      },
      refactor_slice: {
        id: "refactor_slice",
        status: "supported",
        executionTier: "tier0_static",
      },
      verified_patch: {
        id: "verified_patch",
        status: "supported",
        executionTier: "tier0_static",
      },
      native_move_symbol: {
        id: "native_move_symbol",
        status: "unsupported",
        executionTier: "tier0_static",
      },
      native_rename_symbol: {
        id: "native_rename_symbol",
        status: "unsupported",
        executionTier: "tier0_static",
      },
      gate_typecheck: {
        id: "gate_typecheck",
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["pyright", "mypy"],
      },
      gate_public_api: {
        id: "gate_public_api",
        status: overrides?.publicApiStatus ?? "partial",
        executionTier: "tier0_static",
        notes: "Python public_api checks __all__ and top-level non-private exports.",
      },
      gate_architecture_fitness: {
        id: "gate_architecture_fitness",
        status: "supported",
        executionTier: "tier0_static",
      },
      gate_project_tests: {
        id: "gate_project_tests",
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["pytest"],
      },
      gate_external_checks: {
        id: "gate_external_checks",
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["ruff"],
      },
      dead_code_analysis: {
        id: "dead_code_analysis",
        status: "unsupported",
        executionTier: "tier1_exec",
      },
    },
  };
}

function makeEmptyFitness(): VerificationArchitectureFitnessSnapshot {
  return { cycleCount: 0, cycles: [], escapeHatches: [], fileComplexity: [] };
}

function makePythonPublicApi(): VerificationPublicApiSnapshot {
  const entry = createWorkspacePath("app/__init__.py");
  if (!entry.ok) {
    throw new Error(entry.error.message);
  }
  return {
    schemaVersion: "3.0",
    identityVersion: "py-identity-1.0",
    scopeFingerprint: "py-scope-fp-1",
    languageId: PYTHON_LANGUAGE_ID,
    entryFiles: [entry.value],
    scope: {
      projectId: PYTHON_PROJECT_ID,
      mode: "auto",
      logicalEntries: ["."],
      entryFiles: [entry.value],
      buildConditionFingerprint: "python-static",
    },
    coverage: { protectedCount: 0, limitations: [] },
    analyzer: { name: "python-tree-sitter", version: "1.0.0" },
    configFingerprint: { hash: "py-fp-1", options: {} },
    exportCount: 0,
    exports: [],
  };
}

describe("verification/domain/capabilityPolicy", () => {
  it("degrades missing requires_toolchain gates to optional by default in refactor mode, writes limitations, and lets pipeline reach safe_to_commit with honest skipped status", async () => {
    const matrix = makePythonMatrix();
    const missingTools: RuntimeToolchainAvailability = {
      typecheck: {
        available: false,
        toolName: null,
        version: null,
        detail: "Neither pyright nor mypy is installed.",
      },
      projectTests: {
        available: false,
        toolName: null,
        version: null,
        detail: "pytest is not installed in environment.",
      },
    };

    const resolved = resolveEffectiveVerificationPolicy(
      DEFAULT_REFACTOR_VERIFICATION_POLICY,
      matrix,
      missingTools,
      { mode: "refactor" },
    );

    expect(resolved.effectivePolicy.gates.typecheck).toEqual({ enabled: true, required: false });
    expect(resolved.effectivePolicy.gates.project_tests).toEqual({
      enabled: true,
      required: false,
    });
    expect(resolved.effectivePolicy.gates.architecture_fitness).toEqual({
      enabled: true,
      required: true,
    });
    expect(resolved.effectivePolicy.gates.public_api).toEqual({ enabled: true, required: true });
    expect(resolved.degradations.map((d) => [d.gateId, d.reasonCode])).toEqual([
      ["typecheck", "TOOL_NOT_AVAILABLE"],
      ["public_api", "PARTIAL_CAPABILITY"],
      ["project_tests", "TOOL_NOT_AVAILABLE"],
    ]);
    expect(resolved.limitations.some((l) => l.includes("TOOL_NOT_AVAILABLE"))).toBe(true);

    const apiSnapshot = makePythonPublicApi();
    const fitnessSnapshot = makeEmptyFitness();
    const report = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY,
      capabilityMatrix: matrix,
      runtimeToolchainAvailability: missingTools,
      policyResolutionOptions: { mode: "refactor" },
      publicApiProvider: {
        captureBaseline: () => ok(apiSnapshot),
        captureCandidate: () => ok(apiSnapshot),
      },
      architectureFitnessProvider: {
        captureBaseline: () => ok(fitnessSnapshot),
        captureCandidate: () => ok(fitnessSnapshot),
      },
    });

    expect(report.decision).toBe("safe_to_commit");
    expect(report).toMatchObject({ policyDisclosure: {
      originallyRequired: ["typecheck", "public_api", "architecture_fitness", "project_tests"],
      effectivelyRequired: ["public_api", "architecture_fitness"],
      degradedGates: ["typecheck", "project_tests"], degraded: true, requireFullToolchain: false,
    } });
    const typecheckGate = report.gates.find((g) => g.gateId === "typecheck");
    const testGate = report.gates.find((g) => g.gateId === "project_tests");
    expect(typecheckGate?.status).toBe("skipped");
    expect(typecheckGate?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
    expect(testGate?.status).toBe("skipped");
    expect(testGate?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
    expect(report.limitations.some((l) => l.includes("TOOL_NOT_AVAILABLE"))).toBe(true);
  });

  it("fails closed with inconclusive when requireFullToolchain is true and a required tool is missing", async () => {
    const matrix = makePythonMatrix();
    const missingTypecheck: RuntimeToolchainAvailability = {
      typecheck: {
        available: false,
        toolName: null,
        version: null,
        detail: "pyright binary not found on PATH.",
      },
      projectTests: {
        available: true,
        toolName: "pytest",
        version: "8.0.0",
        detail: "pytest available.",
      },
    };

    const resolved = resolveEffectiveVerificationPolicy(
      DEFAULT_REFACTOR_VERIFICATION_POLICY,
      matrix,
      missingTypecheck,
      { mode: "refactor", requireFullToolchain: true },
    );

    expect(resolved.effectivePolicy.gates.typecheck).toEqual({ enabled: true, required: true });

    const apiSnapshot = makePythonPublicApi();
    const fitnessSnapshot = makeEmptyFitness();
    const report = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        gates: {
          ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
          project_tests: { enabled: false, required: false },
        },
      },
      capabilityMatrix: matrix,
      runtimeToolchainAvailability: missingTypecheck,
      policyResolutionOptions: { mode: "refactor", requireFullToolchain: true },
      publicApiProvider: {
        captureBaseline: () => ok(apiSnapshot),
        captureCandidate: () => ok(apiSnapshot),
      },
      architectureFitnessProvider: {
        captureBaseline: () => ok(fitnessSnapshot),
        captureCandidate: () => ok(fitnessSnapshot),
      },
    });

    expect(report.decision).toBe("inconclusive");
    expect(report).toMatchObject({ policyDisclosure: {
      degradedGates: [], degraded: false, requireFullToolchain: true,
      effectivelyRequired: expect.arrayContaining(["typecheck"]),
    } });
    const typecheckGate = report.gates.find((g) => g.gateId === "typecheck");
    expect(typecheckGate?.status).toBe("skipped");
    expect(typecheckGate?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
  });

  it("never degrades project_tests in lock_behavior mode and handles unsupported gates honestly", () => {
    const matrix = makePythonMatrix({ publicApiStatus: "unsupported" });
    const unavailable: RuntimeToolchainAvailability = {
      typecheck: { available: false, toolName: null, version: null, detail: "missing pyright" },
      projectTests: { available: false, toolName: null, version: null, detail: "missing pytest" },
    };

    const lockResolved = resolveEffectiveVerificationPolicy(
      DEFAULT_REFACTOR_VERIFICATION_POLICY,
      matrix,
      unavailable,
      { mode: "lock_behavior", requireFullToolchain: false },
    );
    expect(lockResolved.effectivePolicy.gates.project_tests).toEqual({
      enabled: true,
      required: true,
    });
    expect(lockResolved.effectivePolicy.gates.public_api).toEqual({
      enabled: true,
      required: false,
    });
    expect(
      lockResolved.degradations.some(
        (d) => d.gateId === "public_api" && d.reasonCode === "UNSUPPORTED_BY_LANGUAGE",
      ),
    ).toBe(true);

    const strictUnsupported = resolveEffectiveVerificationPolicy(
      DEFAULT_REFACTOR_VERIFICATION_POLICY,
      matrix,
      unavailable,
      { mode: "refactor", requireFullToolchain: true },
    );
    expect(strictUnsupported.effectivePolicy.gates.public_api).toEqual({
      enabled: true,
      required: true,
    });
  });

  it("never escalates an originally optional gate to required when requireFullToolchain is true and tool is unavailable or unsupported", () => {
    const matrix = makePythonMatrix({ publicApiStatus: "unsupported" });
    const unavailable: RuntimeToolchainAvailability = {
      typecheck: {
        available: false,
        toolName: null,
        version: null,
        detail: "pyright is not installed.",
      },
      projectTests: {
        available: false,
        toolName: null,
        version: null,
        detail: "pytest is not installed.",
      },
    };

    const optionalPolicy = {
      ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
      gates: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
        typecheck: { enabled: true, required: false },
        public_api: { enabled: true, required: false },
        project_tests: { enabled: true, required: false },
      },
    };

    const resolved = resolveEffectiveVerificationPolicy(
      optionalPolicy,
      matrix,
      unavailable,
      { mode: "refactor", requireFullToolchain: true },
    );

    expect(resolved.effectivePolicy.gates.typecheck).toEqual({ enabled: true, required: false });
    expect(resolved.effectivePolicy.gates.public_api).toEqual({ enabled: true, required: false });
    expect(resolved.effectivePolicy.gates.project_tests).toEqual({ enabled: true, required: false });
    for (const notice of resolved.degradations) {
      expect(notice.message).toContain("remains optional");
      expect(notice.message).not.toContain("degraded from required to optional");
    }
  });
});
