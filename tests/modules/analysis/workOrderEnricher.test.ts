import { describe, expect, it } from "vitest";
import { computeDependencyGraphReport } from "../../../src/modules/analysis/domain/metrics.js";
import { buildRefactorPlan } from "../../../src/modules/analysis/domain/refactorPlan.js";
import type { ArchitectureFitnessSnapshot } from "../../../src/modules/analysis/domain/fitnessTypes.js";
import type { UnknownScanReport } from "../../../src/modules/analysis/domain/types.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

describe("buildRefactorPlan + workOrderEnricher (pure domain)", () => {
  it("prepends lock_behavior work order before untested hotspots and cycle-break work orders, and flags blocking unknowns", () => {
    const monolith = wp("src/monolith.ts");
    const testedLeaf = wp("src/testedLeaf.ts");
    const cycleA = wp("src/cycleA.ts");
    const cycleB = wp("src/cycleB.ts");
    const dynFile = wp("src/dynamicLoader.ts");
    const existingTest = wp("tests/testedLeaf.test.ts");

    const graph = computeDependencyGraphReport({
      nodes: [monolith, testedLeaf, cycleA, cycleB, dynFile],
      edges: [
        { from: cycleA, to: cycleB, kind: "runtime" },
        { from: cycleB, to: cycleA, kind: "type-only" },
        { from: monolith, to: testedLeaf, kind: "runtime" },
      ],
      effectiveLinesByFile: new Map([
        [monolith, 240],
        [testedLeaf, 150],
        [cycleA, 90],
        [cycleB, 85],
        [dynFile, 40],
      ]),
    });

    const unknowns: UnknownScanReport = {
      summary: {
        total: 1,
        bySeverity: { blocking: 1, warning: 0, info: 0 },
        byCategory: {
          dynamic_import: 1,
          dynamic_execution: 0,
          metaprogramming: 0,
          type_bypass: 0,
          unsupported_syntax: 0,
          cross_language_boundary: 0,
          eval_call: 0,
          new_function: 0,
          unresolved_import: 0,
          explicit_any: 0,
        },
      },
      items: [
        {
          id: "unk:dynamic_import:src/dynamicLoader.ts:3:10",
          category: "dynamic_import",
          severity: "blocking",
          file: dynFile,
          position: { line: 3, column: 10 },
          reason: "Dynamic import with non-literal specifier.",
          impact: "Static analysis cannot trace runtime-resolved modules.",
          suggestedAction: "Inspect manually before refactoring.",
        },
      ],
      limitations: [],
    };

    const fitness: ArchitectureFitnessSnapshot = {
      cycleCount: 1,
      cycles: graph.cycles,
      escapeHatches: [],
      fileComplexity: [
        {
          file: monolith,
          effectiveLines: 240,
          maxFunctionLines: 140,
          maxFunctionLinesName: "processEverything",
          maxFunctionLinesLine: 10,
          maxCyclomaticComplexity: 24,
          maxComplexityFunctionName: "processEverything",
          maxComplexityFunctionLine: 10,
        },
        {
          file: testedLeaf,
          effectiveLines: 150,
          maxFunctionLines: 80,
          maxFunctionLinesName: "transform",
          maxFunctionLinesLine: 5,
          maxCyclomaticComplexity: 16,
          maxComplexityFunctionName: "transform",
          maxComplexityFunctionLine: 5,
        },
      ],
    };

    const plan = buildRefactorPlan({
      dependencyGraph: graph,
      unknowns,
      architectureFitness: fitness,
      relatedTestFilesByFile: {
        [monolith]: [],
        [testedLeaf]: [existingTest],
        [cycleA]: [],
        [cycleB]: [],
        [dynFile]: [],
      },
    });

    expect(plan.workOrders.length).toBeGreaterThanOrEqual(5);
    // Priorities must be strictly 1..N
    expect(plan.workOrders.map((wo) => wo.priority)).toEqual(
      plan.workOrders.map((_, idx) => idx + 1),
    );

    // Untested cycle gets lock_behavior before break_cycle
    const cycleLock = plan.workOrders.find(
      (wo) => wo.recommendedMode === "lock_behavior" && wo.targetFiles.includes(cycleA),
    );
    const cycleBreak = plan.workOrders.find((wo) => wo.recommendedIntent === "break_cycle");
    expect(cycleLock).toBeDefined();
    expect(cycleBreak).toBeDefined();
    expect(cycleLock!.priority).toBeLessThan(cycleBreak!.priority);
    expect(cycleBreak!.prerequisites).toContain(cycleLock!.orderId);
    expect(cycleBreak!.acceptanceCriteria.some((c) => c.includes("cycles: 1 -> 0"))).toBe(true);

    // Untested hotspot gets lock_behavior immediately before its refactor work order
    const monolithLock = plan.workOrders.find(
      (wo) => wo.recommendedMode === "lock_behavior" && wo.targetFiles.includes(monolith),
    );
    const monolithRefactor = plan.workOrders.find(
      (wo) => wo.recommendedMode === "refactor" && wo.targetFiles.includes(monolith),
    );
    expect(monolithLock).toBeDefined();
    expect(monolithRefactor).toBeDefined();
    expect(monolithLock!.priority).toBeLessThan(monolithRefactor!.priority);
    expect(monolithRefactor!.prerequisites).toContain(monolithLock!.orderId);
    expect(monolithRefactor!.recommendedIntent).toBe("split_module");

    // Already-tested hotspot skips lock_behavior prerequisite
    const testedLeafLock = plan.workOrders.find(
      (wo) => wo.recommendedMode === "lock_behavior" && wo.targetFiles.includes(testedLeaf),
    );
    const testedLeafRefactor = plan.workOrders.find(
      (wo) => wo.recommendedMode === "refactor" && wo.targetFiles.includes(testedLeaf),
    );
    expect(testedLeafLock).toBeUndefined();
    expect(testedLeafRefactor?.relatedTestFiles).toEqual([existingTest]);
    expect(testedLeafRefactor?.prerequisites).toEqual([]);

    // File with blocking unknown is flagged for human approval
    const blockedOrder = plan.workOrders.find((wo) => wo.targetFiles.includes(dynFile));
    expect(blockedOrder?.requiresHumanApproval).toBe(true);
    expect(blockedOrder?.blockingUnknownIds).toEqual(["unk:dynamic_import:src/dynamicLoader.ts:3:10"]);
  });
});
