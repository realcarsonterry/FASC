import { describe, expect, it } from "vitest";
import { TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  runTypeCheckGate,
} from "../../../src/modules/verification/public.js";
import type {
  VerificationDiagnosticsSnapshot,
  VerificationTypeDiagnostic,
} from "../../../src/modules/verification/public.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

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
    throw new Error(`Invalid test path: ${raw}`);
  }
  return parsed.value;
}

function makeSnapshot(
  diagnostics: readonly VerificationTypeDiagnostic[],
): VerificationDiagnosticsSnapshot {
  const errorCount = diagnostics.filter((d) => d.category === "error").length;
  const warningCount = diagnostics.filter((d) => d.category === "warning").length;
  return {
    languageId: TYPESCRIPT_LANGUAGE_ID,
    projectId: DEFAULT_PROJECT_ID,
    analyzer: { name: "typescript", version: "6.0.3" },
    summary: {
      total: diagnostics.length,
      errorCount,
      warningCount,
      suggestionCount: 0,
      messageCount: 0,
    },
    diagnostics,
  };
}

describe("verification/gates/typeCheckGate", () => {
  it("passes when baseline already has errors and candidate adds 0 new errors, even if line numbers shift, while disclosing baseline count", async () => {
    const baseline = makeSnapshot([
      {
        code: 2322,
        category: "error",
        message: "Type 'string' is not assignable to type 'number'.",
        file: wsPath("src/legacy.ts"),
        position: { line: 10, column: 5 },
      },
      {
        code: 2339,
        category: "error",
        message: "Property 'foo' does not exist on type '{}'.",
        file: wsPath("src/legacy.ts"),
        position: { line: 22, column: 11 },
      },
    ]);
    const candidate = makeSnapshot([
      {
        code: 2322,
        category: "error",
        message: "Type 'string' is not assignable to type 'number'.",
        file: wsPath("src/legacy.ts"),
        position: { line: 18, column: 5 },
      },
      {
        code: 2339,
        category: "error",
        message: "Property 'foo' does not exist on type '{}'.",
        file: wsPath("src/legacy.ts"),
        position: { line: 35, column: 11 },
      },
    ]);

    const report = await runTypeCheckGate({
      provider: {
        collectBaseline: () => ok(baseline),
        collectCandidate: () => ok(candidate),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.typecheck,
    });

    expect(report.status).toBe("passed");
    expect(report.reasonCode).toBe("BASELINE_ERRORS_DISCLOSED");
    expect(report.warnings.some((w) => w.includes("2 type check error(s)"))).toBe(true);
    expect(report.details.kind).toBe("typecheck");
    if (report.details.kind === "typecheck") {
      expect(report.details.baselineErrorCount).toBe(2);
      expect(report.details.preExistingErrorCount).toBe(2);
      expect(report.details.newErrorCount).toBe(0);
      expect(report.details.baselineDisclosed).toBe(true);
    }
  });

  it("fails when baseline has errors and candidate introduces new error(s) including duplicate error signatures", async () => {
    const existingError: VerificationTypeDiagnostic = {
      code: 2322,
      category: "error",
      message: "Type 'string' is not assignable to type 'number'.",
      file: wsPath("src/legacy.ts"),
      position: { line: 10, column: 5 },
    };
    const duplicateNewError: VerificationTypeDiagnostic = {
      code: 2322,
      category: "error",
      message: "Type 'string' is not assignable to type 'number'.",
      file: wsPath("src/legacy.ts"),
      position: { line: 44, column: 9 },
    };

    const report = await runTypeCheckGate({
      provider: {
        collectBaseline: () => ok(makeSnapshot([existingError])),
        collectCandidate: () => ok(makeSnapshot([existingError, duplicateNewError])),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.typecheck,
    });

    expect(report.status).toBe("failed");
    expect(report.reasonCode).toBe("NEW_TYPE_ERRORS");
    expect(report.summary).toContain("1 new error(s)");
    expect(report.summary).toContain("baseline already had 1 error(s)");
    if (report.details.kind === "typecheck") {
      expect(report.details.baselineErrorCount).toBe(1);
      expect(report.details.preExistingErrorCount).toBe(1);
      expect(report.details.newErrorCount).toBe(1);
      expect(report.details.newErrors).toEqual([duplicateNewError]);
    }
  });

  it("supports strict failOnBaselineErrors policy and standalone workspace typecheck mode", async () => {
    const errDiag: VerificationTypeDiagnostic = {
      code: 2304,
      category: "error",
      message: "Cannot find name 'missingVar'.",
      file: wsPath("src/app.ts"),
      position: { line: 1, column: 1 },
    };

    const strictBaselineReport = await runTypeCheckGate({
      provider: {
        collectBaseline: () => ok(makeSnapshot([errDiag])),
        collectCandidate: () => ok(makeSnapshot([errDiag])),
      },
      policy: { failOnBaselineErrors: true },
    });
    expect(strictBaselineReport.status).toBe("failed");
    expect(strictBaselineReport.reasonCode).toBe("BASELINE_ERRORS_DISCLOSED");

    const standaloneFail = await runTypeCheckGate({
      provider: { collectCandidate: () => ok(makeSnapshot([errDiag])) },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.typecheck,
    });
    expect(standaloneFail.status).toBe("failed");
    expect(standaloneFail.reasonCode).toBe("STANDALONE_TYPE_ERRORS");

    const standalonePass = await runTypeCheckGate({
      provider: { collectCandidate: () => ok(makeSnapshot([])) },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.typecheck,
    });
    expect(standalonePass.status).toBe("passed");
    expect(standalonePass.reasonCode).toBe("PASSED");
  });

  it("returns inconclusive when diagnostics provider returns an error", async () => {
    const report = await runTypeCheckGate({
      provider: {
        collectCandidate: () =>
          err({ code: "TS_PROJECT_INIT_FAILED", message: "Could not load tsconfig." }),
      },
      policy: DEFAULT_REFACTOR_VERIFICATION_POLICY.typecheck,
    });
    expect(report.status).toBe("inconclusive");
    expect(report.reasonCode).toBe("DIAGNOSTICS_UNAVAILABLE");
  });
});
