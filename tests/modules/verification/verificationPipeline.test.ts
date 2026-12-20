import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  runVerificationPipeline,
} from "../../../src/modules/verification/public.js";
import type {
  VerificationDiagnosticsSnapshot,
  VerificationPublicApiSnapshot,
} from "../../../src/modules/verification/public.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const FIXTURE_DIR = path.resolve(process.cwd(), "fixtures/messy-monolith");

const DEFAULT_PROJECT_ID = (() => {
  const res = formatProjectUnitId({ languageId: TYPESCRIPT_LANGUAGE_ID, rootPath: "." });
  if (!res.ok) {
    throw new Error(res.error.message);
  }
  return res.value;
})();

function wsPath(raw: string) {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid path: ${raw}`);
  }
  return parsed.value;
}

const CLEAN_DIAGNOSTICS: VerificationDiagnosticsSnapshot = {
  languageId: TYPESCRIPT_LANGUAGE_ID,
  projectId: DEFAULT_PROJECT_ID,
  analyzer: { name: "typescript", version: "6.0.3" },
  summary: { total: 0, errorCount: 0, warningCount: 0, suggestionCount: 0, messageCount: 0 },
  diagnostics: [],
};

const FAILING_DIAGNOSTICS: VerificationDiagnosticsSnapshot = {
  languageId: TYPESCRIPT_LANGUAGE_ID,
  projectId: DEFAULT_PROJECT_ID,
  analyzer: { name: "typescript", version: "6.0.3" },
  summary: { total: 1, errorCount: 1, warningCount: 0, suggestionCount: 0, messageCount: 0 },
  diagnostics: [
    {
      code: 2322,
      category: "error",
      message: "Type 'string' is not assignable to type 'number'.",
      file: wsPath("src/index.ts"),
      position: { line: 1, column: 1 },
      source: "typescript",
    },
  ],
};

const SAMPLE_API: VerificationPublicApiSnapshot = {
  schemaVersion: "3.0",
  identityVersion: "ts-identity-1.0",
  scopeFingerprint: "ts-scope-fp-1",
  languageId: TYPESCRIPT_LANGUAGE_ID,
  entryFiles: [wsPath("src/index.ts")],
  scope: {
    projectId: DEFAULT_PROJECT_ID,
    mode: "auto",
    logicalEntries: ["."],
    entryFiles: [wsPath("src/index.ts")],
    buildConditionFingerprint: "explicit-entries",
  },
  coverage: { protectedCount: 1, limitations: [] },
  analyzer: { name: "typescript", version: "6.0.3" },
  configFingerprint: { hash: "same", options: { strict: true } },
  exportCount: 1,
  exports: [
    {
      entryFile: wsPath("src/index.ts"),
      name: "hello",
      category: "value",
      signature: "() => string",
      comparisonSignature: "() => string",
      comparisonIndeterminateReason: null,
      identity: {
        projectId: DEFAULT_PROJECT_ID,
        scopeId: ".",
        qualifiedName: "hello",
      },
      reExportSource: null,
    },
  ],
};

describe("verification/verificationPipeline", () => {
  it("runs enabled gates in order and short-circuits remaining gates when failFast is enabled", async () => {
    const publicApiSpy = vi.fn(() => ok(SAMPLE_API));
    const report = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        failFast: true,
      },
      typeDiagnosticsProvider: {
        collectBaseline: () => ok(CLEAN_DIAGNOSTICS),
        collectCandidate: () => ok(FAILING_DIAGNOSTICS),
      },
      publicApiProvider: {
        captureBaseline: () => ok(SAMPLE_API),
        captureCandidate: publicApiSpy,
      },
    });

    expect(report.decision).toBe("blocked");
    expect(publicApiSpy).not.toHaveBeenCalled();
    expect(report.gates.map((g) => [g.gateId, g.status, g.reasonCode])).toEqual([
      ["typecheck", "failed", "NEW_TYPE_ERRORS"],
      ["public_api", "skipped", "SHORT_CIRCUITED"],
      ["architecture_fitness", "skipped", "SHORT_CIRCUITED"],
      ["external_checks", "skipped", "SHORT_CIRCUITED"],
      ["project_tests", "skipped", "SHORT_CIRCUITED"],
    ]);
    expect(report.actionableFeedback).toHaveLength(1);
    expect(report.actionableFeedback[0]?.code).toBe("TS2322");
  });

  it("captures unexpected exceptions thrown by a gate provider as structured inconclusive reports", async () => {
    const report = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        gates: {
          typecheck: { enabled: true, required: true },
          public_api: { enabled: true, required: true },
          architecture_fitness: { enabled: false, required: false },
          external_checks: { enabled: false, required: false },
          project_tests: { enabled: false, required: false },
        },
      },
      typeDiagnosticsProvider: {
        collectCandidate: () => {
          throw new Error("Simulated compiler crash");
        },
      },
      publicApiProvider: {
        captureBaseline: () => ok(SAMPLE_API),
        captureCandidate: () => ok(SAMPLE_API),
      },
    });

    expect(report.decision).toBe("inconclusive");
    expect(report.gates[0]?.gateId).toBe("typecheck");
    expect(report.gates[0]?.status).toBe("inconclusive");
    expect(report.gates[0]?.reasonCode).toBe("GATE_UNEXPECTED_ERROR");
    expect(report.gates[0]?.summary).toContain("Simulated compiler crash");
    expect(report.gates[1]?.status).toBe("passed");
  });

  it("fails closed as inconclusive when an enabled gate has no injected provider", async () => {
    const report = await runVerificationPipeline({
      workspacePath: FIXTURE_DIR,
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        gates: {
          typecheck: { enabled: true, required: true },
          public_api: { enabled: true, required: true },
          architecture_fitness: { enabled: false, required: false },
          external_checks: { enabled: false, required: false },
          project_tests: { enabled: false, required: false },
        },
      },
    });

    expect(report.decision).toBe("inconclusive");
    expect(report.gates.map((g) => g.status)).toEqual(["inconclusive", "inconclusive"]);
    expect(report.gates.map((g) => g.reasonCode)).toEqual([
      "DIAGNOSTICS_UNAVAILABLE",
      "PUBLIC_API_UNAVAILABLE",
    ]);
  });
});
