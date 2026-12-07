import { describe, expect, it } from "vitest";
import {
  CAPABILITY_IDS,
  getCapabilityEntry,
  hasUsableCapability,
  isCapabilityUsable,
  listCapabilitiesByStatus,
  listRequiredToolchainCapabilities,
} from "../../../src/languages/contracts/public.js";
import type {
  CapabilityEntry,
  CapabilityId,
  CapabilityStatus,
  LanguageAdapter,
  LanguageCapabilityMatrix,
} from "../../../src/languages/contracts/public.js";
import { createLanguageRegistry } from "../../../src/languages/registry/public.js";
import { createLanguageId } from "../../../src/shared/languageId.js";
import type { LanguageId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";

function mustLanguageId(raw: string): LanguageId {
  const result = createLanguageId(raw);
  if (!result.ok) {
    throw new Error(`Invalid test languageId '${raw}': ${result.error.message}`);
  }
  return result.value;
}

function buildCapabilityMatrix(
  languageId: LanguageId,
  overrides: Partial<Record<CapabilityId, Partial<CapabilityEntry>>> = {},
): LanguageCapabilityMatrix {
  const entries = {} as Record<CapabilityId, CapabilityEntry>;
  for (const id of CAPABILITY_IDS) {
    const override = overrides[id];
    entries[id] = {
      id,
      status: override?.status ?? "supported",
      executionTier: override?.executionTier ?? "tier0_static",
      ...(override?.requiredTools !== undefined ? { requiredTools: override.requiredTools } : {}),
      ...(override?.notes !== undefined ? { notes: override.notes } : {}),
    };
  }
  return {
    languageId,
    displayName: languageId.toUpperCase(),
    graphGranularity: languageId === "go" ? "package" : "file",
    typecheckSource: languageId === "typescript" ? "builtin_session" : "external_toolchain",
    capabilities: entries,
  };
}

function buildStubAdapter(
  languageId: LanguageId,
  capabilityOverrides: Partial<Record<CapabilityId, Partial<CapabilityEntry>>> = {},
): LanguageAdapter {
  return {
    languageId,
    capabilities: buildCapabilityMatrix(languageId, capabilityOverrides),
    detector: {
      languageId,
      executionTier: "tier0_static",
      async detectProjects() {
        return ok([]);
      },
    },
    analysis: {
      languageId,
      executionTier: "tier0_static",
      async openSession() {
        throw new Error("not invoked in registry unit test");
      },
    },
    syntaxAndPatch: {
      languageId,
      executionTier: "tier0_static",
      async verifyWrittenSyntax() {
        return { ok: true };
      },
      isTestFilePath: () => false,
      isManagedSourceFile: () => true,
      getIgnoredScanDirs: () => [],
    },
    verification: {
      languageId,
      typecheckTier: "tier1_exec",
      projectTestsTier: "tier1_exec",
      async probeToolchain() {
        return {
          typecheck: { available: false, toolName: null, version: null, detail: "stub" },
          projectTests: { available: false, toolName: null, version: null, detail: "stub" },
        };
      },
      async collectTypeDiagnostics() {
        throw new Error("not invoked in registry unit test");
      },
      async resolveTestCommand() {
        return { kind: "skipped", reasonCode: "NO_TEST_RUNNER", message: "stub" };
      },
      describeLockBehaviorTestRequirement: () => "Configure a test runner.",
    },
    worktreeDependency: {
      languageId,
      executionTier: "tier0_static",
      async resolveDependencyContext() {
        return ok({
          strategy: "none",
          readonlyLookupRoots: [],
          envOverrides: {},
          limitations: [],
        });
      },
    },
    nativeTransform: null,
  };
}

describe("languages/contracts capability helpers", () => {
  it("queries capability statuses and toolchain requirements deterministically", () => {
    const pyId = mustLanguageId("python");
    const matrix = buildCapabilityMatrix(pyId, {
      symbols_and_references: { status: "partial" },
      native_move_symbol: { status: "unsupported" },
      native_rename_symbol: { status: "unsupported" },
      gate_typecheck: {
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["pyright", "mypy"],
      },
      gate_project_tests: {
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["pytest"],
      },
    });

    expect(getCapabilityEntry(matrix, "gate_typecheck").requiredTools).toEqual(["pyright", "mypy"]);
    expect(isCapabilityUsable("supported")).toBe(true);
    expect(isCapabilityUsable("partial")).toBe(true);
    expect(isCapabilityUsable("requires_toolchain")).toBe(false);
    expect(isCapabilityUsable("unsupported")).toBe(false);

    expect(hasUsableCapability(matrix, "dependency_graph")).toBe(true);
    expect(hasUsableCapability(matrix, "symbols_and_references")).toBe(true);
    expect(hasUsableCapability(matrix, "gate_typecheck")).toBe(false);
    expect(hasUsableCapability(matrix, "native_move_symbol")).toBe(false);

    const unsupportedIds = listCapabilitiesByStatus(matrix, "unsupported").map((e) => e.id);
    expect(unsupportedIds).toEqual(["native_move_symbol", "native_rename_symbol"]);

    const toolchainIds = listRequiredToolchainCapabilities(matrix).map((e) => e.id);
    expect(toolchainIds).toEqual(["gate_typecheck", "gate_project_tests"]);
  });
});

describe("languages/registry/createLanguageRegistry", () => {
  it("registers adapters without global state and returns deterministic sorted snapshots", () => {
    const tsId = mustLanguageId("typescript");
    const pyId = mustLanguageId("python");
    const goId = mustLanguageId("go");

    const tsAdapter = buildStubAdapter(tsId);
    const pyAdapter = buildStubAdapter(pyId, {
      symbols_and_references: { status: "partial" },
      native_move_symbol: { status: "unsupported" },
      gate_typecheck: {
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["pyright"],
      },
    });

    const created = createLanguageRegistry([tsAdapter, pyAdapter]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const registry = created.value;
    expect(registry.getAdapter(tsId)).toBe(tsAdapter);
    expect(registry.getAdapter(pyId)).toBe(pyAdapter);
    expect(registry.getAdapter(goId)).toBeNull();

    expect(registry.listAdapters().map((adapter) => adapter.languageId)).toEqual([pyId, tsId]);
    expect(registry.listCapabilityMatrices().map((matrix) => matrix.languageId)).toEqual([
      pyId,
      tsId,
    ]);
    expect(Object.isFrozen(registry.listAdapters())).toBe(true);
    expect(Object.isFrozen(registry.listCapabilityMatrices())).toBe(true);

    // Separate registry instance stays isolated (no module-level global mutable state)
    const emptyRegistry = createLanguageRegistry([]);
    expect(emptyRegistry.ok).toBe(true);
    if (!emptyRegistry.ok) return;
    expect(emptyRegistry.value.listAdapters()).toEqual([]);
    expect(registry.listAdapters()).toHaveLength(2);
  });

  it("fails closed on duplicate language registration", () => {
    const tsId = mustLanguageId("typescript");
    const result = createLanguageRegistry([buildStubAdapter(tsId), buildStubAdapter(tsId)]);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("DUPLICATE_LANGUAGE_ID");
      expect(result.error.languageId).toBe(tsId);
    }
  });

  it("fails closed when any port or capability matrix languageId disagrees with adapter.languageId", () => {
    const tsId = mustLanguageId("typescript");
    const pyId = mustLanguageId("python");
    const base = buildStubAdapter(tsId);

    const mismatchedVariants: LanguageAdapter[] = [
      { ...base, capabilities: { ...base.capabilities, languageId: pyId } },
      { ...base, detector: { ...base.detector, languageId: pyId } },
      { ...base, analysis: { ...base.analysis, languageId: pyId } },
      { ...base, syntaxAndPatch: { ...base.syntaxAndPatch, languageId: pyId } },
      { ...base, verification: { ...base.verification, languageId: pyId } },
      {
        ...base,
        worktreeDependency: {
          languageId: pyId,
          executionTier: "tier0_static",
          async resolveDependencyContext() {
            return ok({
              strategy: "none",
              readonlyLookupRoots: [],
              envOverrides: {},
              limitations: [],
            });
          },
        },
      },
      {
        ...base,
        nativeTransform: {
          languageId: pyId,
          executionTier: "tier0_static",
          async planMoveSymbol() {
            throw new Error("unused");
          },
          async planRenameSymbol() {
            throw new Error("unused");
          },
          async applyTransformPlan() {
            throw new Error("unused");
          },
        },
      },
    ];

    for (const adapter of mismatchedVariants) {
      const result = createLanguageRegistry([adapter]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("ADAPTER_LANGUAGE_MISMATCH");
        expect(result.error.languageId).toBe(tsId);
      }
    }
  });

  it("evaluates requireCapability with stable error codes across all capability statuses", () => {
    const pyId = mustLanguageId("python");
    const goId = mustLanguageId("go");

    const statuses: Record<CapabilityId, Partial<CapabilityEntry>> = {
      dependency_graph: { status: "supported" as CapabilityStatus },
      symbols_and_references: { status: "partial" as CapabilityStatus },
      refactor_slice: { status: "supported" as CapabilityStatus },
      verified_patch: { status: "supported" as CapabilityStatus },
      native_move_symbol: { status: "unsupported" as CapabilityStatus },
      native_rename_symbol: { status: "unsupported" as CapabilityStatus },
      gate_typecheck: {
        status: "requires_toolchain" as CapabilityStatus,
        executionTier: "tier1_exec",
        requiredTools: ["pyright", "mypy"],
      },
      gate_public_api: { status: "partial" as CapabilityStatus },
      gate_architecture_fitness: { status: "supported" as CapabilityStatus },
      gate_project_tests: {
        status: "requires_toolchain" as CapabilityStatus,
        executionTier: "tier1_exec",
      },
    };

    const created = createLanguageRegistry([buildStubAdapter(pyId, statuses)]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const registry = created.value;

    const supported = registry.requireCapability(pyId, "dependency_graph");
    expect(supported.ok).toBe(true);
    if (supported.ok) {
      expect(supported.value.status).toBe("supported");
    }

    const partial = registry.requireCapability(pyId, "symbols_and_references");
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.value.status).toBe("partial");
    }

    const missingLang = registry.requireCapability(goId, "dependency_graph");
    expect(missingLang.ok).toBe(false);
    if (!missingLang.ok) {
      expect(missingLang.error.code).toBe("LANGUAGE_NOT_REGISTERED");
      expect(missingLang.error.languageId).toBe(goId);
      expect(missingLang.error.capabilityId).toBe("dependency_graph");
    }

    const unsupported = registry.requireCapability(pyId, "native_move_symbol");
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.error.code).toBe("CAPABILITY_UNSUPPORTED");
      expect(unsupported.error.capabilityId).toBe("native_move_symbol");
    }

    const requiresTools = registry.requireCapability(pyId, "gate_typecheck");
    expect(requiresTools.ok).toBe(false);
    if (!requiresTools.ok) {
      expect(requiresTools.error.code).toBe("CAPABILITY_REQUIRES_TOOLCHAIN");
      expect(requiresTools.error.requiredTools).toEqual(["pyright", "mypy"]);
    }

    const requiresToolsNoList = registry.requireCapability(pyId, "gate_project_tests");
    expect(requiresToolsNoList.ok).toBe(false);
    if (!requiresToolsNoList.ok) {
      expect(requiresToolsNoList.error.code).toBe("CAPABILITY_REQUIRES_TOOLCHAIN");
      expect(requiresToolsNoList.error.requiredTools).toBeUndefined();
    }
  });
});
