import { describe, expect, it } from "vitest";
import type { StandardEscapeHatchCategory } from "../../../src/languages/contracts/public.js";
import { createTypeScriptPatchSupport } from "../../../src/languages/typescript/public.js";
import {
  buildActionableFeedback,
  DEFAULT_ARCHITECTURE_FITNESS_POLICY,
  evaluateArchitectureFitnessDiff,
  runArchitectureFitnessGate,
} from "../../../src/modules/verification/public.js";
import type {
  ArchitectureFitnessGatePolicy,
  VerificationArchitectureFitnessSnapshot,
  VerificationEscapeHatchFinding,
  VerificationFileComplexityMetrics,
  VerificationGateReport,
} from "../../../src/modules/verification/public.js";
import { createProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

const TEST_PROJECT_ID = (() => {
  const parsed = createProjectUnitId("typescript:.");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
})();

const tsPatchSupport = createTypeScriptPatchSupport();
const isTsTestFile = (file: WorkspacePath): boolean => tsPatchSupport.isTestFilePath(file, ".");

function ws(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) {
    throw new Error(`Invalid workspace path: ${raw}`);
  }
  return res.value;
}

function makeMetrics(
  file: string,
  effectiveLines: number,
  maxFunctionLines = 20,
  maxCyclomaticComplexity = 4,
): VerificationFileComplexityMetrics {
  return {
    file: ws(file),
    effectiveLines,
    maxFunctionLines,
    maxFunctionLinesName: "fn",
    maxFunctionLinesLine: 1,
    maxCyclomaticComplexity,
    maxComplexityFunctionName: "fn",
    maxComplexityFunctionLine: 1,
  };
}

function makeHatch(
  file: string,
  category: StandardEscapeHatchCategory,
  rawKind: string,
  line = 1,
): VerificationEscapeHatchFinding {
  return {
    category,
    rawKind,
    file: ws(file),
    position: { line, column: 1 },
    detail: `detected ${rawKind}`,
  };
}

function makePolicy(
  overrides: Partial<ArchitectureFitnessGatePolicy>,
): ArchitectureFitnessGatePolicy {
  return {
    ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
    isTestFilePath: isTsTestFile,
    ...overrides,
  };
}

describe("verification/domain/architectureFitnessDiff", () => {
  it("blocks any net-new escape hatch added in touched production files", () => {
    const baseline: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [makeMetrics("src/service.ts", 100)],
    };
    const candidate: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [
        makeHatch("src/service.ts", "type_bypass", "explicit_any", 12),
        makeHatch("src/service.ts", "unsafe_cast", "double_cast_unknown", 15),
        makeHatch("src/service.ts", "checker_suppression", "ts_ignore", 20),
        makeHatch("src/service.ts", "swallowed_error", "empty_catch", 25),
      ],
      fileComplexity: [makeMetrics("src/service.ts", 105)],
    };

    const diff = evaluateArchitectureFitnessDiff(
      baseline,
      candidate,
      makePolicy({ touchedFiles: [ws("src/service.ts")] }),
    );
    expect(diff.passed).toBe(false);
    expect(diff.primaryReasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
    expect(diff.netEscapeHatchDeltas["type_bypass:explicit_any"]).toBe(1);
    expect(diff.netEscapeHatchDeltas["unsafe_cast:double_cast_unknown"]).toBe(1);
    expect(diff.netEscapeHatchDeltas["checker_suppression:ts_ignore"]).toBe(1);
    expect(diff.netEscapeHatchDeltas["swallowed_error:empty_catch"]).toBe(1);
    expect(diff.violations).toHaveLength(4);
  });

  it("allows moving an existing any verbatim from an old touched file to a new touched file, but blocks offsetting via an untouched file", () => {
    const baseline: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [
        makeHatch("src/legacy.ts", "type_bypass", "explicit_any", 10),
        makeHatch("src/unrelated.ts", "type_bypass", "explicit_any", 5),
      ],
      fileComplexity: [makeMetrics("src/legacy.ts", 200), makeMetrics("src/unrelated.ts", 50)],
    };

    const migratedCandidate: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [
        makeHatch("src/extracted.ts", "type_bypass", "explicit_any", 8),
        makeHatch("src/unrelated.ts", "type_bypass", "explicit_any", 5),
      ],
      fileComplexity: [
        makeMetrics("src/legacy.ts", 140),
        makeMetrics("src/extracted.ts", 60),
        makeMetrics("src/unrelated.ts", 50),
      ],
    };

    const migrated = evaluateArchitectureFitnessDiff(
      baseline,
      migratedCandidate,
      makePolicy({ touchedFiles: [ws("src/legacy.ts"), ws("src/extracted.ts")] }),
    );
    expect(migrated.passed).toBe(true);
    expect(migrated.netEscapeHatchDeltas["type_bypass:explicit_any"]).toBe(0);

    const cheatCandidate: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [
        makeHatch("src/legacy.ts", "type_bypass", "explicit_any", 10),
        makeHatch("src/legacy.ts", "type_bypass", "explicit_any", 30),
      ],
      fileComplexity: [makeMetrics("src/legacy.ts", 200), makeMetrics("src/unrelated.ts", 50)],
    };

    const cheated = evaluateArchitectureFitnessDiff(
      baseline,
      cheatCandidate,
      makePolicy({ touchedFiles: [ws("src/legacy.ts")] }),
    );
    expect(cheated.passed).toBe(false);
    expect(cheated.primaryReasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
    expect(cheated.netEscapeHatchDeltas["type_bypass:explicit_any"]).toBe(1);
  });

  it("handles lock_behavior test files smoothly (even outside tsconfig) while blocking suppression hatches in included test files", () => {
    const baseline: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [makeMetrics("src/app.ts", 120)],
    };

    const validLockCandidate: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [makeHatch("tests/included.test.ts", "type_bypass", "explicit_any", 4)],
      fileComplexity: [
        makeMetrics("src/app.ts", 120),
        makeMetrics("tests/included.test.ts", 500, 120, 20),
      ],
    };

    const validDiff = evaluateArchitectureFitnessDiff(
      baseline,
      validLockCandidate,
      makePolicy({
        mode: "lock_behavior",
        touchedFiles: [ws("tests/outside-tsconfig.test.ts"), ws("tests/included.test.ts")],
      }),
    );
    expect(validDiff.passed).toBe(true);

    const cheatingLockCandidate: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [
        makeHatch("tests/included.test.ts", "checker_suppression", "ts_nocheck", 1),
        makeHatch("tests/included.test.ts", "linter_suppression", "eslint_disable", 2),
      ],
      fileComplexity: [makeMetrics("src/app.ts", 120), makeMetrics("tests/included.test.ts", 30)],
    };

    const blockedDiff = evaluateArchitectureFitnessDiff(
      baseline,
      cheatingLockCandidate,
      makePolicy({
        mode: "lock_behavior",
        touchedFiles: [ws("tests/included.test.ts")],
      }),
    );
    expect(blockedDiff.passed).toBe(false);
    expect(blockedDiff.primaryReasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
    expect(blockedDiff.violations).toHaveLength(2);
  });

  it("enforces cycle monotonicity and requireCycleReduction for break_cycle intent", () => {
    const baseline: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 1,
      cycles: [{ id: "c1", files: [ws("src/a.ts"), ws("src/b.ts")] }],
      escapeHatches: [],
      fileComplexity: [makeMetrics("src/a.ts", 50), makeMetrics("src/b.ts", 50)],
    };

    const regressed: VerificationArchitectureFitnessSnapshot = {
      ...baseline,
      cycleCount: 2,
      cycles: [
        { id: "c1", files: [ws("src/a.ts"), ws("src/b.ts")] },
        { id: "c2", files: [ws("src/c.ts"), ws("src/d.ts")] },
      ],
    };
    const regDiff = evaluateArchitectureFitnessDiff(
      baseline,
      regressed,
      makePolicy({ touchedFiles: [ws("src/c.ts"), ws("src/d.ts")] }),
    );
    expect(regDiff.passed).toBe(false);
    expect(regDiff.primaryReasonCode).toBe("CYCLE_REGRESSION");

    const unchanged = evaluateArchitectureFitnessDiff(
      baseline,
      baseline,
      makePolicy({
        touchedFiles: [ws("src/a.ts")],
        patchIntent: "break_cycle",
        requireCycleReduction: true,
      }),
    );
    expect(unchanged.passed).toBe(false);
    expect(unchanged.primaryReasonCode).toBe("CYCLE_NOT_REDUCED");

    const reduced = evaluateArchitectureFitnessDiff(
      baseline,
      { ...baseline, cycleCount: 0, cycles: [] },
      makePolicy({
        touchedFiles: [ws("src/a.ts")],
        patchIntent: "break_cycle",
        requireCycleReduction: true,
      }),
    );
    expect(reduced.passed).toBe(true);
    expect(reduced.cycleDelta).toBe(-1);
  });

  it("blocks unjustified oversized new files while granting transitional two-step split exemption with warning", () => {
    const smallBaseline: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [makeMetrics("src/small.ts", 120)],
    };
    const unjustifiedCandidate: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [makeMetrics("src/small.ts", 100), makeMetrics("src/hugeNew.ts", 400)],
    };
    const blocked = evaluateArchitectureFitnessDiff(
      smallBaseline,
      unjustifiedCandidate,
      makePolicy({ touchedFiles: [ws("src/small.ts"), ws("src/hugeNew.ts")] }),
    );
    expect(blocked.passed).toBe(false);
    expect(blocked.primaryReasonCode).toBe("COMPLEXITY_REGRESSION");

    const monolithBaseline: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [makeMetrics("src/monolith.ts", 900, 60, 12)],
    };
    const splitCandidate: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [
        makeMetrics("src/monolith.ts", 480, 58, 11),
        makeMetrics("src/monolithPartB.ts", 420, 55, 10),
      ],
    };
    const exempted = evaluateArchitectureFitnessDiff(
      monolithBaseline,
      splitCandidate,
      makePolicy({ touchedFiles: [ws("src/monolith.ts"), ws("src/monolithPartB.ts")] }),
    );
    expect(exempted.passed).toBe(true);
    expect(exempted.warnings).toHaveLength(1);
    expect(exempted.warnings[0]).toContain("Transitional two-step split exemption");
  });

  it("returns skipped when no baseline provider is supplied to ArchitectureFitnessGate", async () => {
    const report = await runArchitectureFitnessGate({
      provider: {
        captureCandidate: () =>
          ok({
            cycleCount: 0,
            cycles: [],
            escapeHatches: [],
            fileComplexity: [],
          }),
      },
      policy: DEFAULT_ARCHITECTURE_FITNESS_POLICY,
    });

    expect(report.status).toBe("skipped");
    expect(report.reasonCode).toBe("NO_BASELINE_SNAPSHOT");
  });

  it("extracts bounded structured actionable feedback across all 4 failed gates", () => {
    const gates: VerificationGateReport[] = [
      {
        gateId: "typecheck",
        status: "failed",
        reasonCode: "NEW_TYPE_ERRORS",
        summary: "1 new type error",
        durationMs: 1,
        warnings: [],
        details: {
          kind: "typecheck",
          mode: "diff",
          baselineErrorCount: 0,
          candidateErrorCount: 1,
          preExistingErrorCount: 0,
          newErrorCount: 1,
          resolvedErrorCount: 0,
          newErrors: [
            {
              code: 2322,
              category: "error",
              message: "Type 'string' is not assignable to type 'number'.",
              file: ws("src/a.ts"),
              position: { line: 4, column: 3 },
            },
          ],
          baselineDisclosed: false,
        },
      },
      {
        gateId: "public_api",
        status: "failed",
        reasonCode: "BREAKING_PUBLIC_API_CHANGE",
        summary: "1 removed",
        durationMs: 1,
        warnings: [],
        details: {
          kind: "public_api",
          mode: "diff",
          candidateExportCount: 0,
          scopeMode: null,
          coverage: null,
          uncoveredExports: [],
          added: [],
          removed: [
            {
              entryFile: ws("src/index.ts"),
              name: "run",
              category: "value",
              signature: "() => void",
              comparisonSignature: "() => void",
              comparisonIndeterminateReason: null,
              identity: {
                projectId: TEST_PROJECT_ID,
                scopeId: ".",
                qualifiedName: "run",
              },
              reExportSource: null,
            },
          ],
          changed: [],
          compilerMismatch: null,
          incomparableReason: null,
          incomparableDetail: null,
        },
      },
      {
        gateId: "architecture_fitness",
        status: "failed",
        reasonCode: "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
        summary: "1 violation",
        durationMs: 1,
        warnings: [],
        details: {
          kind: "architecture_fitness",
          mode: "diff",
          baselineCycleCount: 0,
          candidateCycleCount: 0,
          cycleDelta: 0,
          netEscapeHatchDeltas: {
            "type_bypass:explicit_any": 1,
          },
          violations: [
            {
              code: "ANTI_CHEAT_ESCAPE_HATCH_ADDED",
              file: ws("src/a.ts"),
              line: 2,
              message: "Added +1 type_bypass:explicit_any",
              suggestedFix: "Remove explicit_any",
            },
          ],
        },
      },
      {
        gateId: "project_tests",
        status: "failed",
        reasonCode: "TEST_EXIT_NON_ZERO",
        summary: "Tests failed with code 1",
        durationMs: 10,
        warnings: [],
        details: {
          kind: "project_tests",
          scriptPresent: true,
          testScript: "node --test",
          authorized: true,
          commandDisplay: "npm run test",
          exitCode: 1,
          signal: null,
          terminationReason: "completed",
          timedOut: false,
          durationMs: 10,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutSummary: "",
          stderrSummary: "AssertionError: expected 1 to equal 2",
          environmentFingerprint: null,
        },
      },
    ];

    const feedback = buildActionableFeedback(gates);
    expect(feedback.map((item) => item.gateId)).toEqual([
      "typecheck",
      "public_api",
      "architecture_fitness",
      "project_tests",
    ]);
    expect(feedback[0]?.code).toBe("TS2322");
    expect(feedback[2]?.code).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");

    const capped = buildActionableFeedback(gates, 2);
    expect(capped).toHaveLength(2);
  });

  it("blocks net-new blocking unknowns (e.g. eval_call) while allowing unchanged pre-existing blocking unknowns", () => {
    const baseSnapshot: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [makeMetrics("src/internal.ts", 20)],
      blockingUnknowns: [],
    };
    const candWithNewEval: VerificationArchitectureFitnessSnapshot = {
      ...baseSnapshot,
      blockingUnknowns: [
        {
          id: "eval_call:src/internal.ts:4:10",
          category: "dynamic_execution",
          rawCategory: "eval_call",
          file: ws("src/internal.ts"),
          position: { line: 4, column: 10 },
          reason: "Direct eval() invocation executes dynamically constructed code.",
        },
      ],
    };

    const blocked = evaluateArchitectureFitnessDiff(baseSnapshot, candWithNewEval, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [ws("src/internal.ts")],
    });
    expect(blocked.passed).toBe(false);
    expect(blocked.primaryReasonCode).toBe("BLOCKING_UNKNOWN_ADDED");
    expect(blocked.violations).toHaveLength(1);
    expect(blocked.violations[0]?.file).toBe(ws("src/internal.ts"));
    expect(blocked.violations[0]?.line).toBe(4);

    // Pre-existing blocking unknown with zero net increase is NOT flagged as BLOCKING_UNKNOWN_ADDED
    // (preflight approvalVerifier handles baseline blocking unknowns with fingerprint-bound approval).
    const unchanged = evaluateArchitectureFitnessDiff(candWithNewEval, candWithNewEval, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [ws("src/internal.ts")],
    });
    expect(unchanged.passed).toBe(true);
    expect(unchanged.violations).toHaveLength(0);

    // Policy opt-out is respected when forbidNewBlockingUnknowns is explicitly false.
    const optedOut = evaluateArchitectureFitnessDiff(baseSnapshot, candWithNewEval, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [ws("src/internal.ts")],
      forbidNewBlockingUnknowns: false,
    });
    expect(optedOut.passed).toBe(true);
  });
});

describe("R4.4 SCC containment", () => {
  function graph(groups: string[], asPackages = false, extra = ""): VerificationArchitectureFitnessSnapshot {
    return {
      cycleCount:groups.length,escapeHatches:[],fileComplexity:[],
      cycles:groups.map((group,index)=>({
        id:String(index),files:[...(asPackages ? "xy" : group),...extra].map(n=>ws(n+".ts")),
        ...(asPackages ? {packages:[...group]} : {}),
      })),
    };
  }
  it.each([
    {name:"replacement",before:["ab"],after:["cd"],pass:false},
    {name:"expansion",before:["ab"],after:["abc"],pass:false},
    {name:"merge",before:["ab","cd"],after:["abcd"],pass:false},
    {name:"partial merge",before:["ab","cd"],after:["ac"],pass:false},
    {name:"new self loop",before:["ab"],after:["c"],pass:false},
    {name:"reordered",before:["ab"],after:["ba"],pass:true},
    {name:"shrink",before:["abc"],after:["ab"],pass:true},
    {name:"disappear",before:["abc"],after:[],pass:true},
    {name:"count increase still forbidden",before:["abcd"],after:["ab","cd"],pass:false},
  ])("$name", ({before,after,pass})=>{
    const diff=evaluateArchitectureFitnessDiff(graph(before),graph(after),makePolicy({touchedFiles:[]}));
    expect(diff.passed).toBe(pass);
    if (!pass) expect(diff.primaryReasonCode).toBe("CYCLE_REGRESSION");
  });
  it("uses Go package identity even with unchanged files",()=>{
    expect(evaluateArchitectureFitnessDiff(graph(["ab"],true),graph(["cd"],true),makePolicy({touchedFiles:[]})).passed).toBe(false);
  });
  it("allows file churn inside the same package SCC",()=>{
    expect(evaluateArchitectureFitnessDiff(graph(["ab"],true),graph(["ba"],true,"z"),makePolicy({touchedFiles:[]})).passed).toBe(true);
  });
  it("does not trade a new cycle for an overall count reduction",()=>{
    expect(evaluateArchitectureFitnessDiff(graph(["ab","cd"]),graph(["ef"]),makePolicy({
      touchedFiles:[],requireCycleReduction:true,
    })).primaryReasonCode).toBe("CYCLE_REGRESSION");
  });
});
