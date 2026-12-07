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
import { err, ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

function wsPath(raw: string) {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test path: ${raw}`);
  }
  return parsed.value;
}

function makeSnapshot(overrides?: {
  readonly analyzerVersion?: string;
  readonly fingerprintHash?: string;
  readonly compilerOptions?: Record<string, unknown>;
  readonly exports?: readonly VerificationPublicApiExportEntry[];
}): VerificationPublicApiSnapshot {
  const exports = overrides?.exports ?? [
    {
      entryFile: wsPath("src/index.ts"),
      name: "calculateTotal",
      category: "value",
      signature: "(amount: number) => number",
      reExportSource: null,
    },
  ];
  return {
    schemaVersion: "1.0",
    languageId: TYPESCRIPT_LANGUAGE_ID,
    entryFiles: [wsPath("src/index.ts")],
    analyzer: { name: "typescript", version: overrides?.analyzerVersion ?? "6.0.3" },
    configFingerprint: {
      hash: overrides?.fingerprintHash ?? "fp-hash-1",
      options: overrides?.compilerOptions ?? { strict: true, target: "ES2022" },
    },
    exportCount: exports.length,
    exports,
  };
}

describe("verification/gates/publicApiGate", () => {
  it("fails on removed export and changed export signature or category", async () => {
    const baseline = makeSnapshot({
      exports: [
        {
          entryFile: wsPath("src/index.ts"),
          name: "calculateTotal",
          category: "value",
          signature: "(amount: number) => number",
          reExportSource: null,
        },
        {
          entryFile: wsPath("src/index.ts"),
          name: "legacyHelper",
          category: "value",
          signature: "() => void",
          reExportSource: null,
        },
      ],
    });
    const candidate = makeSnapshot({
      exports: [
        {
          entryFile: wsPath("src/index.ts"),
          name: "calculateTotal",
          category: "value",
          signature: "(amount: number, currency: string) => number",
          reExportSource: null,
        },
      ],
    });

    const report = await runPublicApiGate({
      provider: {
        captureBaseline: () => ok(baseline),
        captureCandidate: () => ok(candidate),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
    });

    expect(report.status).toBe("failed");
    expect(report.reasonCode).toBe("BREAKING_PUBLIC_API_CHANGE");
    expect(report.details.kind).toBe("public_api");
    if (report.details.kind === "public_api") {
      expect(report.details.removed.map((item) => item.name)).toEqual(["legacyHelper"]);
      expect(report.details.changed).toHaveLength(1);
      expect(report.details.changed[0]?.name).toBe("calculateTotal");
      expect(report.details.added).toHaveLength(0);
    }
  });

  it("reports added exports explicitly and blocks only when policy.failOnAddedExports is true", async () => {
    const baseline = makeSnapshot();
    const candidate = makeSnapshot({
      exports: [
        ...baseline.exports,
        {
          entryFile: wsPath("src/index.ts"),
          name: "newFormatter",
          category: "value",
          signature: "(value: string) => string",
          reExportSource: null,
        },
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

    const report = await runPublicApiGate({
      provider: {
        captureBaseline: () => ok(baseline),
        captureCandidate: () => ok(candidate),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.publicApi,
    });

    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("COMPILER_FINGERPRINT_MISMATCH");
    if (report.details.kind === "public_api") {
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
});
