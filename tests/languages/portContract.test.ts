import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CAPABILITY_IDS,
  CAPABILITY_STATUSES,
  TYPECHECK_SOURCES,
} from "../../src/languages/contracts/public.js";
import type {
  CapabilityId,
  CapabilityStatus,
  LanguageAdapter,
  LanguagePortErrorCode,
  UnifiedPublicApiSnapshot,
} from "../../src/languages/contracts/public.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");

/* ------------------------------------------------------------------ */
/* Frozen contract surface                                              */
/* ------------------------------------------------------------------ */

const FROZEN_CAPABILITY_IDS = [
  "dependency_graph",
  "symbols_and_references",
  "refactor_slice",
  "verified_patch",
  "native_move_symbol",
  "native_rename_symbol",
  "gate_typecheck",
  "gate_public_api",
  "gate_architecture_fitness",
  "gate_project_tests",
  "gate_external_checks",
  "dead_code_analysis",
] as const satisfies readonly CapabilityId[];

type UncoveredCapabilityId = Exclude<CapabilityId, (typeof FROZEN_CAPABILITY_IDS)[number]>;
const capabilityIdsAreExhaustive: UncoveredCapabilityId extends never ? true : false = true;

const FROZEN_CAPABILITY_STATUSES = [
  "supported",
  "partial",
  "requires_toolchain",
  "unsupported",
] as const satisfies readonly CapabilityStatus[];

const FROZEN_PORT_ERROR_CODES = [
  "PROJECT_DETECTION_FAILED",
  "SESSION_OPEN_FAILED",
  "ANALYSIS_FAILED",
  "FILE_NOT_IN_PROJECT",
  "SYMBOL_NOT_FOUND",
  "INVALID_INPUT",
  "TOOLCHAIN_UNAVAILABLE",
  "EXECUTABLE_CONFIG_AUTH_REQUIRED",
  "EXTERNAL_CHECK_FAILED",
  "VERIFICATION_FAILED",
  "DEPENDENCY_RESOLUTION_FAILED",
  "TRANSFORM_UNSUPPORTED",
  "TRANSFORM_FAILED",
  "CAPABILITY_UNSUPPORTED",
] as const satisfies readonly LanguagePortErrorCode[];

type UncoveredPortErrorCode = Exclude<LanguagePortErrorCode, (typeof FROZEN_PORT_ERROR_CODES)[number]>;
const portErrorCodesAreExhaustive: UncoveredPortErrorCode extends never ? true : false = true;

const FROZEN_SNAPSHOT_KEYS = [
  "analyzer",
  "configFingerprint",
  "coverage",
  "entryFiles",
  "exportCount",
  "exports",
  "identityVersion",
  "languageId",
  "schemaVersion",
  "scope",
  "scopeFingerprint",
];

const FROZEN_SCOPE_KEYS = [
  "buildConditionFingerprint",
  "entryFiles",
  "logicalEntries",
  "mode",
  "projectId",
];

// `uncoveredExports` is the D-01 narrow-scope disclosure surface: named identities only,
// never a fabricated percentage. It is optional and present only when really enumerated.
const FROZEN_COVERAGE_KEYS = ["discoveredCount", "limitations", "protectedCount", "uncoveredExports"];

const FROZEN_EXPORT_ENTRY_KEYS = [
  "category",
  "comparisonIndeterminateReason",
  "comparisonSignature",
  "entryFile",
  "identity",
  "name",
  "reExportSource",
  "signature",
];

const FROZEN_IDENTITY_KEYS = ["projectId", "qualifiedName", "scopeId"];

const FROZEN_ADAPTER_FIELDS = [
  "analysis",
  "capabilities",
  "detector",
  "languageId",
  "nativeTransform",
  "syntaxAndPatch",
  "verification",
];

/* ------------------------------------------------------------------ */
/* Isolated projects                                                    */
/* ------------------------------------------------------------------ */

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTempTsProject(): string {
  const dir = makeTempDir("fasc-port-ts-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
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
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"port-contract","type":"module"}', "utf8");
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const a = 1;\n", "utf8");
  return dir;
}

function copyFixtureToTemp(fixtureDir: string): string {
  const dir = makeTempDir("fasc-port-fixture-");
  fs.cpSync(path.join(REPO_ROOT, fixtureDir), dir, { recursive: true });
  return dir;
}

async function captureSnapshot(
  adapter: LanguageAdapter,
  workspaceRootAbs: string,
): Promise<UnifiedPublicApiSnapshot> {
  const detected = await adapter.detector.detectProjects({ workspaceRootAbs });
  expect(detected.ok, JSON.stringify(detected)).toBe(true);
  if (!detected.ok) throw new Error("unreachable");
  const projectUnit = detected.value[0];
  if (projectUnit === undefined) throw new Error("detector returned zero project units");
  const opened = await adapter.analysis.openSession({ workspaceRootAbs, projectUnit });
  expect(opened.ok, JSON.stringify(opened)).toBe(true);
  if (!opened.ok) throw new Error("unreachable");
  try {
    const snapshot = await opened.value.capturePublicApi();
    expect(snapshot.ok, JSON.stringify(snapshot)).toBe(true);
    if (!snapshot.ok) throw new Error("unreachable");
    return snapshot.value;
  } finally {
    await opened.value.dispose();
  }
}

function expectCoverageShape(coverage: UnifiedPublicApiSnapshot["coverage"]): void {
  const keys = Object.keys(coverage).sort();
  // Unknown totals must never be reported as a percentage: only counts + limitations are allowed.
  for (const key of keys) {
    expect(FROZEN_COVERAGE_KEYS).toContain(key);
  }
  expect(keys).toContain("protectedCount");
  expect(keys).toContain("limitations");
  expect(typeof coverage.protectedCount).toBe("number");
  expect(Array.isArray(coverage.limitations)).toBe(true);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});
describe("language port contract (frozen capability, error-code, and snapshot surface)", () => {
  it("freezes exactly 12 capability ids and 4 capability statuses", () => {
    expect(capabilityIdsAreExhaustive).toBe(true);
    expect([...CAPABILITY_IDS]).toEqual([...FROZEN_CAPABILITY_IDS]);
    expect(CAPABILITY_IDS).toHaveLength(12);
    expect([...CAPABILITY_STATUSES]).toEqual([...FROZEN_CAPABILITY_STATUSES]);
    expect([...TYPECHECK_SOURCES]).toEqual(["builtin_session", "external_toolchain", "none"]);
  });

  it("freezes the 14 language port error codes at compile time", () => {
    expect(portErrorCodesAreExhaustive).toBe(true);
    expect(FROZEN_PORT_ERROR_CODES).toHaveLength(14);
  });

  it("keeps every language matrix complete and internally consistent", () => {
    const adapters = [
      createTypeScriptLanguageAdapter(),
      createPythonLanguageAdapter(),
      createGoLanguageAdapter(),
    ];
    for (const adapter of adapters) {
      const matrix = adapter.capabilities;
      expect(matrix.languageId).toBe(adapter.languageId);
      expect(Object.keys(matrix.capabilities).sort()).toEqual([...FROZEN_CAPABILITY_IDS].sort());
      for (const id of FROZEN_CAPABILITY_IDS) {
        const entry = matrix.capabilities[id];
        expect(entry.id, `${matrix.languageId}:${id}`).toBe(id);
        expect(FROZEN_CAPABILITY_STATUSES).toContain(entry.status);
        expect(["tier0_static", "tier1_exec"]).toContain(entry.executionTier);
      }
      expect(["file", "package"]).toContain(matrix.graphGranularity);
      expect([...TYPECHECK_SOURCES]).toContain(matrix.typecheckSource);
    }
  });

  it("freezes the per-language capability status truth table", () => {
    const statusOf = (adapter: LanguageAdapter): Record<string, string> => {
      const table: Record<string, string> = {};
      for (const id of FROZEN_CAPABILITY_IDS) table[id] = adapter.capabilities.capabilities[id].status;
      return table;
    };

    expect(statusOf(createTypeScriptLanguageAdapter())).toEqual({
      dependency_graph: "supported",
      symbols_and_references: "supported",
      refactor_slice: "supported",
      verified_patch: "supported",
      native_move_symbol: "supported",
      native_rename_symbol: "supported",
      gate_typecheck: "supported",
      gate_public_api: "supported",
      gate_architecture_fitness: "supported",
      gate_project_tests: "requires_toolchain",
      gate_external_checks: "requires_toolchain",
      dead_code_analysis: "requires_toolchain",
    });

    expect(statusOf(createPythonLanguageAdapter())).toEqual({
      dependency_graph: "supported",
      symbols_and_references: "partial",
      refactor_slice: "supported",
      verified_patch: "supported",
      native_move_symbol: "unsupported",
      native_rename_symbol: "unsupported",
      gate_typecheck: "requires_toolchain",
      gate_public_api: "supported",
      gate_architecture_fitness: "supported",
      gate_project_tests: "requires_toolchain",
      gate_external_checks: "requires_toolchain",
      dead_code_analysis: "unsupported",
    });

    expect(statusOf(createGoLanguageAdapter())).toEqual({
      dependency_graph: "supported",
      symbols_and_references: "partial",
      refactor_slice: "supported",
      verified_patch: "supported",
      native_move_symbol: "unsupported",
      native_rename_symbol: "unsupported",
      gate_typecheck: "requires_toolchain",
      gate_public_api: "supported",
      gate_architecture_fitness: "supported",
      gate_project_tests: "requires_toolchain",
      gate_external_checks: "requires_toolchain",
      dead_code_analysis: "requires_toolchain",
    });
  });

  it("keeps every language adapter port surface complete", () => {
    const adapters = [
      createTypeScriptLanguageAdapter(),
      createPythonLanguageAdapter(),
      createGoLanguageAdapter(),
    ];
    for (const adapter of adapters) {
      for (const field of FROZEN_ADAPTER_FIELDS) {
        expect(Object.hasOwn(adapter, field), `${adapter.languageId}:${field}`).toBe(true);
      }
      expect(adapter.detector.languageId).toBe(adapter.languageId);
      expect(adapter.analysis.languageId).toBe(adapter.languageId);
      expect(adapter.syntaxAndPatch.languageId).toBe(adapter.languageId);
      expect(adapter.verification.languageId).toBe(adapter.languageId);
      expect(adapter.detector.executionTier).toBe("tier0_static");
      expect(adapter.analysis.executionTier).toBe("tier0_static");
    }
  });

  it("keeps the TypeScript public API snapshot structure at schemaVersion 3.0", async () => {
    const adapter = createTypeScriptLanguageAdapter();
    const snapshot = await captureSnapshot(adapter, createTempTsProject());

    expect(Object.keys(snapshot).sort()).toEqual([...FROZEN_SNAPSHOT_KEYS].sort());
    expect(snapshot.schemaVersion).toBe("3.0");
    expect(snapshot.identityVersion).toBe("ts-identity-1.6");
    expect(snapshot.scopeFingerprint.length).toBeGreaterThan(0);
    expect(snapshot.languageId).toBe("typescript");
    expect(Object.keys(snapshot.scope).sort()).toEqual([...FROZEN_SCOPE_KEYS].sort());
    expect(snapshot.scope.entryFiles.length).toBeGreaterThan(0);
    expect(snapshot.scope.buildConditionFingerprint.length).toBeGreaterThan(0);
    expectCoverageShape(snapshot.coverage);
    expect(Object.keys(snapshot.analyzer).sort()).toEqual(["name", "version"]);
    expect(snapshot.analyzer.name).toBe("typescript");
    expect(snapshot.analyzer.version.length).toBeGreaterThan(0);
    expect(Object.keys(snapshot.configFingerprint).sort()).toEqual(["hash", "options"]);
    expect(snapshot.exportCount).toBe(snapshot.exports.length);
    for (const entry of snapshot.exports) {
      expect(Object.keys(entry).sort()).toEqual([...FROZEN_EXPORT_ENTRY_KEYS].sort());
      expect(Object.keys(entry.identity).sort()).toEqual([...FROZEN_IDENTITY_KEYS].sort());
      expect(entry.identity.scopeId.length).toBeGreaterThan(0);
      expect(entry.comparisonIndeterminateReason).toBeNull();
    }
  });

  it("keeps the Python and Go public API snapshot structures at schemaVersion 3.0", async () => {
    const pythonSnapshot = await captureSnapshot(
      createPythonLanguageAdapter(),
      copyFixtureToTemp("fixtures/messy-python-monolith"),
    );
    expect(Object.keys(pythonSnapshot).sort()).toEqual([...FROZEN_SNAPSHOT_KEYS].sort());
    expect(pythonSnapshot.schemaVersion).toBe("3.0");
    expect(pythonSnapshot.identityVersion).toBe("py-identity-1.0");
    expect(pythonSnapshot.languageId).toBe("python");
    expect(Object.keys(pythonSnapshot.scope).sort()).toEqual([...FROZEN_SCOPE_KEYS].sort());
    expectCoverageShape(pythonSnapshot.coverage);
    for (const entry of pythonSnapshot.exports) {
      expect(Object.keys(entry).sort()).toEqual([...FROZEN_EXPORT_ENTRY_KEYS].sort());
      expect(Object.keys(entry.identity).sort()).toEqual([...FROZEN_IDENTITY_KEYS].sort());
    }

    const goSnapshot = await captureSnapshot(
      createGoLanguageAdapter(),
      copyFixtureToTemp("fixtures/messy-go-monolith"),
    );
    expect(Object.keys(goSnapshot).sort()).toEqual([...FROZEN_SNAPSHOT_KEYS].sort());
    expect(goSnapshot.schemaVersion).toBe("3.0");
    expect(goSnapshot.identityVersion).toBe("go-identity-1.0");
    expect(goSnapshot.languageId).toBe("go");
    expect(Object.keys(goSnapshot.scope).sort()).toEqual([...FROZEN_SCOPE_KEYS].sort());
    expectCoverageShape(goSnapshot.coverage);
    for (const entry of goSnapshot.exports) {
      expect(Object.keys(entry).sort()).toEqual([...FROZEN_EXPORT_ENTRY_KEYS].sort());
      expect(Object.keys(entry.identity).sort()).toEqual([...FROZEN_IDENTITY_KEYS].sort());
    }
  });

  it("fails closed with a stable port error code for an unknown explicit entry file", async () => {
    const adapter = createTypeScriptLanguageAdapter();
    const workspaceRootAbs = createTempTsProject();
    const detected = await adapter.detector.detectProjects({ workspaceRootAbs });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;
    const projectUnit = detected.value[0];
    if (projectUnit === undefined) return;
    const opened = await adapter.analysis.openSession({ workspaceRootAbs, projectUnit });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    try {
      const missing = createWorkspacePath("src/missing.ts");
      expect(missing.ok).toBe(true);
      if (!missing.ok) return;
      const unknownEntry = await opened.value.capturePublicApi({ entryFiles: [missing.value] });
      expect(unknownEntry.ok).toBe(false);
      if (unknownEntry.ok) return;
      expect(unknownEntry.error.code).toBe("FILE_NOT_IN_PROJECT");
      expect(unknownEntry.error.causeCode).toBe("PUBLIC_API_ENTRY_NOT_FOUND");
      expect(unknownEntry.error.languageId).toBe("typescript");
      expect(FROZEN_PORT_ERROR_CODES).toContain(unknownEntry.error.code);

      const emptyEntry = await opened.value.capturePublicApi({ entryFiles: [] });
      expect(emptyEntry.ok).toBe(false);
      if (emptyEntry.ok) return;
      expect(emptyEntry.error.code).toBe("FILE_NOT_IN_PROJECT");
      expect(emptyEntry.error.causeCode).toBe("PUBLIC_API_ENTRY_NOT_FOUND");
    } finally {
      await opened.value.dispose();
    }
  });
});
