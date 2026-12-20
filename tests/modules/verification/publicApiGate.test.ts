import { describe, expect, it } from "vitest";
import { TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  runPublicApiGate,
} from "../../../src/modules/verification/public.js";
import type {
  VerificationPublicApiExportEntry,
  VerificationPublicApiSnapshot,
} from "../../../src/modules/verification/public.js";
import { createProjectUnitId } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const PROJECT_ID = (() => {
  const parsed = createProjectUnitId("typescript:.");
  if (!parsed.ok) {
    throw new Error(`Invalid test project unit id: ${parsed.error.message}`);
  }
  return parsed.value;
})();

function wsPath(raw: string) {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test path: ${raw}`);
  }
  return parsed.value;
}

interface EntryInput {
  readonly scopeId: string;
  readonly qualifiedName: string;
  readonly category: "value" | "type" | "value-and-type" | "callable" | "constant";
  readonly signature: string;
  readonly comparisonSignature?: string | null;
  readonly indeterminateReason?: string | null;
  readonly entryFile?: string;
}

function makeEntry(input: EntryInput): VerificationPublicApiExportEntry {
  const comparisonSignature =
    input.comparisonSignature === undefined ? input.signature : input.comparisonSignature;
  return {
    entryFile: wsPath(input.entryFile ?? "src/index.ts"),
    name: input.qualifiedName,
    category: input.category,
    signature: input.signature,
    comparisonSignature,
    comparisonIndeterminateReason: input.indeterminateReason ?? null,
    identity: {
      projectId: PROJECT_ID,
      scopeId: input.scopeId,
      qualifiedName: input.qualifiedName,
    },
    reExportSource: null,
  };
}

interface SnapshotInput {
  readonly analyzerVersion?: string;
  readonly fingerprintHash?: string;
  readonly compilerOptions?: Record<string, unknown>;
  readonly schemaVersion?: string;
  readonly identityVersion?: string;
  readonly scopeFingerprint?: string;
  readonly scopeMode?: "auto" | "package-exports" | "explicit-entries" | "all-exports" | "application";
  readonly buildConditionFingerprint?: string;
  readonly exports?: readonly VerificationPublicApiExportEntry[];
  readonly coverage?: VerificationPublicApiSnapshot["coverage"];
}

function makeSnapshotScope(overrides?: SnapshotInput) {
  return {
    projectId: PROJECT_ID,
    mode: overrides?.scopeMode ?? "auto",
    logicalEntries: ["."],
    entryFiles: [wsPath("src/index.ts")],
    buildConditionFingerprint: overrides?.buildConditionFingerprint ?? "explicit-entries",
  };
}

function makeSnapshotToolchain(overrides?: SnapshotInput) {
  return {
    analyzer: { name: "typescript", version: overrides?.analyzerVersion ?? "6.0.3" },
    configFingerprint: {
      hash: overrides?.fingerprintHash ?? "fp-hash-1",
      options: overrides?.compilerOptions ?? { strict: true, target: "ES2022" },
    },
  };
}

function makeSnapshot(overrides?: SnapshotInput): VerificationPublicApiSnapshot {
  const exports =
    overrides?.exports ??
    [makeEntry({ scopeId: ".", qualifiedName: "calculateTotal", category: "value", signature: "(amount: number) => number" })];
  // `schemaVersion` is widened on purpose so the legacy-snapshot refusal path can be exercised.
  const snapshot = {
    schemaVersion: overrides?.schemaVersion ?? "3.0",
    identityVersion: overrides?.identityVersion ?? "ts-identity-1.0",
    scopeFingerprint: overrides?.scopeFingerprint ?? "scope-fp-1",
    languageId: TYPESCRIPT_LANGUAGE_ID,
    entryFiles: [wsPath("src/index.ts")],
    scope: makeSnapshotScope(overrides),
    coverage: overrides?.coverage ?? { protectedCount: exports.length, limitations: [] },
    ...makeSnapshotToolchain(overrides),
    exportCount: exports.length,
    exports,
  };
  return snapshot as VerificationPublicApiSnapshot;
}

function runDiff(baseline: VerificationPublicApiSnapshot, candidate: VerificationPublicApiSnapshot) {
  return runPublicApiGate({
    provider: {
      captureBaseline: () => ok(baseline),
      captureCandidate: () => ok(candidate),
    },
    policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
  });
}

describe("verification/gates/publicApiGate", () => {
  it("fails on removed export and changed export signature or category", async () => {
    const baseline = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "calculateTotal",
          category: "value",
          signature: "(amount: number) => number",
        }),
        makeEntry({
          scopeId: ".",
          qualifiedName: "legacyHelper",
          category: "value",
          signature: "() => void",
        }),
      ],
    });
    const candidate = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "calculateTotal",
          category: "value",
          signature: "(amount: number, currency: string) => number",
        }),
      ],
    });

    const report = await runDiff(baseline, candidate);

    expect(report.status).toBe("failed");
    expect(report.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    expect(report.details.kind).toBe("public_api");
    if (report.details.kind === "public_api") {
      expect(report.details.removed.map((item) => item.name)).toEqual(["legacyHelper"]);
      expect(report.details.changed).toHaveLength(1);
      expect(report.details.changed[0]?.name).toBe("calculateTotal");
      expect(report.details.changed[0]?.identity.scopeId).toBe(".");
      expect(report.details.changed[0]?.beforeComparisonSignature).toBe("(amount: number) => number");
      expect(report.details.added).toHaveLength(0);
      expect(report.details.incomparableReason).toBeNull();
    }
  });

  it("reports added exports explicitly and blocks only when policy.failOnAddedExports is true", async () => {
    const baseline = makeSnapshot();
    const candidate = makeSnapshot({
      exports: [
        ...baseline.exports,
        makeEntry({
          scopeId: ".",
          qualifiedName: "newFormatter",
          category: "value",
          signature: "(value: string) => string",
        }),
      ],
    });

    const defaultReport = await runPublicApiGate({
      provider: {
        captureBaseline: () => ok(baseline),
        captureCandidate: () => ok(candidate),
      },
      policy: { failOnAddedExports: false },
    });
    expect(defaultReport.status).toBe("passed");
    expect(defaultReport.reasonCode).toBe("PUBLIC_API_ADDED_EXPORTS");
    expect(defaultReport.warnings.some((w) => w.includes("newFormatter"))).toBe(true);
    if (defaultReport.details.kind === "public_api") {
      expect(defaultReport.details.added.map((e) => e.name)).toEqual(["newFormatter"]);
    }

    const strictReport = await runPublicApiGate({
      provider: {
        captureBaseline: () => ok(baseline),
        captureCandidate: () => ok(candidate),
      },
      policy: { failOnAddedExports: true },
    });
    expect(strictReport.status).toBe("failed");
    expect(strictReport.reasonCode).toBe("PUBLIC_API_ADDED_EXPORTS");
  });

  it("returns inconclusive when analyzer version or configuration fingerprint differs", async () => {
    const baseline = makeSnapshot({
      analyzerVersion: "5.9.0",
      fingerprintHash: "fp-a",
      compilerOptions: { strict: true, exactOptionalPropertyTypes: false },
    });
    const candidate = makeSnapshot({
      analyzerVersion: "6.0.3",
      fingerprintHash: "fp-b",
      compilerOptions: { strict: true, exactOptionalPropertyTypes: true },
    });

    const report = await runDiff(baseline, candidate);

    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("COMPILER_FINGERPRINT_MISMATCH");
    if (report.details.kind === "public_api") {
      expect(report.details.incomparableReason).toBe("TOOLCHAIN_MISMATCH");
      expect(report.details.compilerMismatch?.baselineAnalyzer.version).toBe("5.9.0");
      expect(report.details.compilerMismatch?.candidateAnalyzer.version).toBe("6.0.3");
      expect(report.details.compilerMismatch?.changedConfigOptions).toEqual([
        "exactOptionalPropertyTypes",
      ]);
    }
  });

  it("returns skipped honestly when no baseline snapshot provider is supplied", async () => {
    const report = await runPublicApiGate({
      provider: {
        captureCandidate: () => ok(makeSnapshot()),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
    });

    expect(report.status).toBe("skipped");
    expect(report.reasonCode).toBe("NO_BASELINE_SNAPSHOT");
    if (report.details.kind === "public_api") {
      expect(report.details.mode).toBe("baseline_missing");
      expect(report.details.candidateExportCount).toBe(1);
      expect(report.details.incomparableReason).toBeNull();
    }
  });

  it("returns skipped when entry file is missing in standalone mode and inconclusive in diff mode", async () => {
    const standalone = await runPublicApiGate({
      provider: {
        captureCandidate: () =>
          err({ code: "PUBLIC_API_ENTRY_NOT_FOUND", message: "No index.ts found." }),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
    });
    expect(standalone.status).toBe("skipped");
    expect(standalone.reasonCode).toBe("PUBLIC_API_ENTRY_NOT_FOUND");
    // The skipped verdict must name the gap AND the write-transaction impact (M29 decision table).
    expect(standalone.summary).toContain("No index.ts found.");
    expect(standalone.summary).toContain("blocked at preflight");
    expect(standalone.warnings.join(" ")).toContain(
      "A write transaction that requires the Public API gate is blocked at preflight",
    );

    const diffMode = await runPublicApiGate({
      provider: {
        captureBaseline: () => ok(makeSnapshot()),
        captureCandidate: () =>
          err({ code: "PUBLIC_API_ENTRY_NOT_FOUND", message: "No index.ts found." }),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
    });
    expect(diffMode.status).toBe("inconclusive");
    expect(diffMode.reasonCode).toBe("PUBLIC_API_ENTRY_NOT_FOUND");
  });

  it("reports an application-type project as skipped, never passed, until alternative evidence is bound (D-04)", async () => {
    const report = await runPublicApiGate({
      provider: {
        captureCandidate: () =>
          err({
            code: "PUBLIC_API_APPLICATION_MODE",
            message:
              "The project is declared as an application: no Public API protection scope exists, so the Public API gate is not executed.",
          }),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
    });
    expect(report.status).toBe("skipped");
    expect(report.reasonCode).toBe("PUBLIC_API_APPLICATION_MODE");
    expect(report.summary).toContain("not executed");
    expect(report.warnings.join(" ")).toContain("alternative verification evidence");
    expect(report.warnings.join(" ")).toContain("stays blocked");
  });

  it("passes when an export moves inside the same logical scope (physical path changes)", async () => {
    const baseline = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "calculateTotal",
          category: "value",
          signature: "(amount: number) => number",
          entryFile: "src/index.ts",
        }),
      ],
    });
    const candidate = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "calculateTotal",
          category: "value",
          signature: "(amount: number) => number",
          entryFile: "src/internal/totals.ts",
        }),
      ],
    });

    const report = await runDiff(baseline, candidate);
    expect(report.status).toBe("passed");
    if (report.details.kind === "public_api") {
      expect(report.details.removed).toHaveLength(0);
      expect(report.details.added).toHaveLength(0);
      expect(report.details.changed).toHaveLength(0);
    }
  });

  it("blocks a cross-scope move because identity is scope-bound", async () => {
    const baseline = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: "./a",
          qualifiedName: "calculateTotal",
          category: "value",
          signature: "(amount: number) => number",
        }),
      ],
    });
    const candidate = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: "./b",
          qualifiedName: "calculateTotal",
          category: "value",
          signature: "(amount: number) => number",
        }),
      ],
    });

    const report = await runDiff(baseline, candidate);
    expect(report.status).toBe("failed");
    if (report.details.kind === "public_api") {
      expect(report.details.removed.map((e) => e.identity.scopeId)).toEqual(["./a"]);
      expect(report.details.added.map((e) => e.identity.scopeId)).toEqual(["./b"]);
    }
  });

  it("never lets same-named exports with different receivers overwrite each other", async () => {
    const baseline = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: "example.com/regression/lib",
          qualifiedName: "(Buffer).Write",
          category: "value",
          signature: "func (b Buffer) Write(p []byte) (int, error)",
        }),
        makeEntry({
          scopeId: "example.com/regression/lib",
          qualifiedName: "(*Buffer).Write",
          category: "value",
          signature: "func (b *Buffer) Write(p []byte) (int, error)",
        }),
      ],
    });
    const candidate = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: "example.com/regression/lib",
          qualifiedName: "(Buffer).Write",
          category: "value",
          signature: "func (b Buffer) Write(p []byte) (int, error)",
        }),
      ],
    });

    const report = await runDiff(baseline, candidate);
    expect(report.status).toBe("failed");
    if (report.details.kind === "public_api") {
      expect(report.details.removed.map((e) => e.identity.qualifiedName)).toEqual([
        "(*Buffer).Write",
      ]);
      expect(report.details.changed).toHaveLength(0);
    }
  });

  it("does not reject a pure union reorder because comparison signatures are canonical", async () => {
    const baseline = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "Shape",
          category: "type",
          signature: "type Shape = Circle | Square",
          comparisonSignature: "type Shape = Circle | Square",
        }),
      ],
    });
    const candidate = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "Shape",
          category: "type",
          signature: "type Shape = Square | Circle",
          comparisonSignature: "type Shape = Circle | Square",
        }),
      ],
    });

    const report = await runDiff(baseline, candidate);
    expect(report.status).toBe("passed");
    if (report.details.kind === "public_api") {
      expect(report.details.changed).toHaveLength(0);
    }
  });

  it("still detects a real signature change hidden behind an identical display signature", async () => {
    const baseline = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "Shape",
          category: "type",
          signature: "type Shape = ...",
          comparisonSignature: "type Shape = Circle | Square",
        }),
      ],
    });
    const candidate = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "Shape",
          category: "type",
          signature: "type Shape = ...",
          comparisonSignature: "type Shape = Circle | Square | Triangle",
        }),
      ],
    });

    const report = await runDiff(baseline, candidate);
    expect(report.status).toBe("failed");
    if (report.details.kind === "public_api") {
      expect(report.details.changed).toHaveLength(1);
    }
  });

  it("refuses to compare when the same logical identity is declared twice", async () => {
    const duplicated = [
      makeEntry({ scopeId: ".", qualifiedName: "calculateTotal", category: "value", signature: "(amount: number) => number" }),
      makeEntry({ scopeId: ".", qualifiedName: "calculateTotal", category: "value", signature: "(amount: number) => number" }),
    ];
    const report = await runDiff(makeSnapshot({ exports: duplicated }), makeSnapshot());

    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("API_IDENTITY_COLLISION");
    if (report.details.kind === "public_api") {
      expect(report.details.incomparableReason).toBe("IDENTITY_COLLISION");
      expect(report.details.incomparableDetail).toContain("baseline");
    }
  });

  it("refuses to compare when a comparison signature is indeterminate", async () => {
    const baseline = makeSnapshot({
      exports: [
        makeEntry({
          scopeId: ".",
          qualifiedName: "Deep",
          category: "type",
          signature: "type Deep = ...",
          comparisonSignature: null,
          indeterminateReason: "canonicalization budget exceeded (8001 nodes).",
        }),
      ],
    });

    const report = await runDiff(baseline, makeSnapshot());
    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("API_SIGNATURE_INCONCLUSIVE");
    if (report.details.kind === "public_api") {
      expect(report.details.incomparableReason).toBe("SIGNATURE_INCONCLUSIVE");
      expect(report.details.incomparableDetail).toContain("budget exceeded");
    }
  });

  it("refuses legacy, version-skewed and scope-mismatched snapshots", async () => {
    const legacy = await runDiff(makeSnapshot({ schemaVersion: "1.0" }), makeSnapshot());
    expect(legacy.status).toBe("inconclusive");
    expect(legacy.reasonCode).toBe("API_SCOPE_INCOMPARABLE");
    if (legacy.details.kind === "public_api") {
      expect(legacy.details.incomparableReason).toBe("SNAPSHOT_SCHEMA_MISMATCH");
    }

    const identitySkew = await runDiff(
      makeSnapshot({ identityVersion: "ts-identity-0.9" }),
      makeSnapshot(),
    );
    expect(identitySkew.reasonCode).toBe("API_SCOPE_INCOMPARABLE");
    if (identitySkew.details.kind === "public_api") {
      expect(identitySkew.details.incomparableReason).toBe("IDENTITY_VERSION_MISMATCH");
    }

    const scopeSkew = await runDiff(
      makeSnapshot({ scopeFingerprint: "scope-fp-other" }),
      makeSnapshot(),
    );
    expect(scopeSkew.reasonCode).toBe("API_SCOPE_INCOMPARABLE");
    if (scopeSkew.details.kind === "public_api") {
      expect(scopeSkew.details.incomparableReason).toBe("SCOPE_INCOMPARABLE");
    }
  });

  it("maps an unresolved build context provider failure to an honest inconclusive verdict", async () => {
    const report = await runPublicApiGate({
      provider: {
        captureBaseline: () => ok(makeSnapshot()),
        captureCandidate: () =>
          err({ code: "BUILD_CONTEXT_UNRESOLVED", message: "Go build file set is ambiguous." }),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
    });

    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("BUILD_CONTEXT_UNRESOLVED");
  });

  it("discloses uncovered exports by name when a narrow auto scope lets a deep deletion pass (D-01)", async () => {
    const baseline = makeSnapshot({
      coverage: {
        protectedCount: 1,
        discoveredCount: 3,
        limitations: [
          "2 export(s) in 1 module(s) outside the resolved protection scope are NOT protected.",
        ],
        uncoveredExports: ["src/deep/beta.ts::beta", "src/deep/beta.ts::gamma"],
      },
    });
    const candidate = makeSnapshot({
      coverage: { protectedCount: 1, discoveredCount: 1, limitations: [] },
    });
    const report = await runDiff(baseline, candidate);

    // M29 contract: default auto commits deep deletion BY DESIGN, but never silently.
    expect(report.status).toBe("passed");
    expect(report.reasonCode).toBe("PASSED");
    if (report.details.kind !== "public_api") {
      throw new Error("expected public_api details");
    }
    expect(report.details.uncoveredExports).toEqual([
      "src/deep/beta.ts::beta",
      "src/deep/beta.ts::gamma",
    ]);
    const disclosure = report.warnings.join("\n");
    expect(disclosure).toContain("NOT covered by this gate");
    expect(disclosure).toContain("src/deep/beta.ts::beta");
    expect(disclosure).toContain("src/deep/beta.ts::gamma");
    expect(disclosure).toContain("did NOT verify their removal");
    expect(disclosure).toContain("--public-api-mode all-exports");
    expect(disclosure).toContain('publicApiMode: "all-exports"');
    expect(`${report.summary}\n${disclosure}`).not.toMatch(/\d+(\.\d+)?%/);
  });

  it("never fabricates a coverage percentage when the export total is unknown", async () => {
    const baseline = makeSnapshot({
      coverage: { protectedCount: 1, limitations: [] },
    });
    const report = await runDiff(baseline, makeSnapshot());
    expect(report.status).toBe("passed");
    expect(report.warnings).toEqual([]);
    if (report.details.kind !== "public_api") {
      throw new Error("expected public_api details");
    }
    expect(report.details.uncoveredExports).toEqual([]);
    expect(report.summary).not.toMatch(/\d+(\.\d+)?%/);
  });
});
