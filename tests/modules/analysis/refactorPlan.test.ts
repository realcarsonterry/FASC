import { describe, expect, it } from "vitest";
import { computeDependencyGraphReport } from "../../../src/modules/analysis/domain/metrics.js";
import { buildRefactorPlan } from "../../../src/modules/analysis/domain/refactorPlan.js";
import { buildUnknownScanReport } from "../../../src/modules/analysis/domain/unknowns.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid test path: ${raw}`);
  }
  return result.value;
}

describe("analysis/domain/refactorPlan", () => {
  it("strictly excludes blocking-unknown files and cyclic files from safeSteps and orders safeSteps bottom-up", () => {
    const leaf = wp("src/leaf.ts");
    const mid = wp("src/mid.ts");
    const top = wp("src/top.ts");
    const dyn = wp("src/dynamic.ts");
    const cycleA = wp("src/cycleA.ts");
    const cycleB = wp("src/cycleB.ts");

    const dependencyGraph = computeDependencyGraphReport({
      nodes: [leaf, mid, top, dyn, cycleA, cycleB],
      edges: [
        { from: mid, to: leaf, kind: "runtime" },
        { from: top, to: mid, kind: "runtime" },
        { from: top, to: dyn, kind: "runtime" },
        { from: cycleA, to: cycleB, kind: "runtime" },
        { from: cycleB, to: cycleA, kind: "runtime" },
      ],
      effectiveLinesByFile: new Map([
        [leaf, 30],
        [mid, 140],
        [top, 25],
        [dyn, 40],
        [cycleA, 50],
        [cycleB, 55],
      ]),
    });

    const unknowns = buildUnknownScanReport([
      {
        category: "dynamic_import",
        severity: "blocking",
        file: dyn,
        position: { line: 4, column: 10 },
        reason: "Dynamic import with non-literal specifier.",
        impact: "Cannot guarantee static reference coverage.",
        suggestedAction: "Replace with static allowlist.",
      },
      {
        category: "explicit_any",
        severity: "warning",
        file: mid,
        position: { line: 12, column: 20 },
        reason: "Explicit any annotation.",
        impact: "Weakens static checks.",
        suggestedAction: "Narrow any to concrete type.",
      },
    ]);

    const plan = buildRefactorPlan({ dependencyGraph, unknowns });

    // Blocking unknown file must be in blockedFiles and NEVER in safeSteps.
    expect(plan.blockedFiles.map((item) => item.file)).toEqual([dyn]);
    expect(plan.blockedFiles[0]?.status).toBe("blocked");
    expect(plan.safeSteps.some((step) => step.file === dyn)).toBe(false);

    // Cyclic files must be in cycleBreakSteps and NEVER in safeSteps.
    expect(plan.cycleBreakSteps).toHaveLength(1);
    expect(plan.cycleBreakSteps[0]?.action).toBe("break_cycle");
    expect(plan.cycleBreakSteps[0]?.files).toEqual([cycleA, cycleB]);
    expect(plan.safeSteps.some((step) => step.file === cycleA || step.file === cycleB)).toBe(false);

    // Acyclic non-blocked files ordered bottom-up: leaf (layer 0) -> mid (layer 1) -> top (layer 2).
    expect(plan.safeSteps.map((step) => step.file)).toEqual([leaf, mid, top]);
    expect(plan.safeSteps.map((step) => step.layer)).toEqual([0, 1, 2]);
    expect(plan.safeSteps[0]?.action).toBe("stabilize_leaf_module");
    expect(plan.safeSteps[0]?.riskLevel).toBe("low");
    expect(plan.safeSteps[1]?.action).toBe("extract_or_split_hotspot");
    expect(plan.safeSteps[1]?.riskLevel).toBe("medium");
    expect(plan.safeSteps[1]?.cautionUnknownIds).toHaveLength(1);

    expect(plan.summary).toEqual({
      totalFiles: 6,
      safeStepCount: 3,
      cycleBreakStepCount: 1,
      blockedFileCount: 1,
      hasBlockingUnknowns: true,
      hasCycles: true,
      diagnosticErrorCount: 0,
    });
  });

  it("annotates cycleBreakStep when a cycle member also has a blocking unknown", () => {
    const cycleBlocked = wp("src/cycleBlocked.ts");
    const cyclePeer = wp("src/cyclePeer.ts");

    const dependencyGraph = computeDependencyGraphReport({
      nodes: [cycleBlocked, cyclePeer],
      edges: [
        { from: cycleBlocked, to: cyclePeer, kind: "runtime" },
        { from: cyclePeer, to: cycleBlocked, kind: "type-only" },
      ],
      effectiveLinesByFile: new Map([
        [cycleBlocked, 20],
        [cyclePeer, 20],
      ]),
    });

    const unknowns = buildUnknownScanReport([
      {
        category: "eval_call",
        severity: "blocking",
        file: cycleBlocked,
        position: { line: 2, column: 3 },
        reason: "Direct eval call.",
        impact: "Dynamic code execution.",
        suggestedAction: "Remove eval.",
      },
    ]);

    const plan = buildRefactorPlan({ dependencyGraph, unknowns });
    expect(plan.safeSteps).toEqual([]);
    expect(plan.blockedFiles).toHaveLength(1);
    expect(plan.blockedFiles[0]?.inCycle).toBe(true);
    expect(plan.cycleBreakSteps).toHaveLength(1);
    expect(plan.cycleBreakSteps[0]?.blockedMemberFiles).toEqual([cycleBlocked]);
    expect(plan.cycleBreakSteps[0]?.blockedUnknownIds).toHaveLength(1);
  });
});
