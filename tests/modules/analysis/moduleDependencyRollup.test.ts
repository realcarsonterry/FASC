import { describe, expect, it } from "vitest";
import { computeModuleDependencyMap } from "../../../src/modules/analysis/public.js";
import type { DependencyEdge } from "../../../src/modules/analysis/public.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid test WorkspacePath: ${raw}`);
  return res.value;
}

describe("moduleDependencyRollup", () => {
  it("strips outer src/ or sourceRoots before applying moduleDepth so sibling modules are not collapsed", () => {
    const files = [
      { path: wp("src/modules/analysis/domain/metrics.ts"), effectiveLines: 120 },
      { path: wp("src/modules/analysis/public.ts"), effectiveLines: 40 },
      { path: wp("src/modules/patching/domain/policy.ts"), effectiveLines: 100 },
      { path: wp("src/shared/result.ts"), effectiveLines: 30 },
    ];
    const edges: DependencyEdge[] = [
      { from: wp("src/modules/analysis/public.ts"), to: wp("src/modules/analysis/domain/metrics.ts"), kind: "runtime" },
      { from: wp("src/modules/analysis/domain/metrics.ts"), to: wp("src/shared/result.ts"), kind: "runtime" },
      { from: wp("src/modules/patching/domain/policy.ts"), to: wp("src/shared/result.ts"), kind: "type-only" },
    ];

    const map = computeModuleDependencyMap({
      files,
      edges,
      projectRoots: ["."],
      sourceRoots: [wp("src")],
      moduleDepth: 2,
    });

    const ids = map.modules.map((m) => m.moduleId);
    expect(ids).toEqual(["src/modules/analysis", "src/modules/patching", "src/shared"]);

    const sharedMod = map.modules.find((m) => m.moduleId === "src/shared");
    expect(sharedMod?.afferentCoupling).toBe(2);
    expect(sharedMod?.efferentCoupling).toBe(0);
    expect(sharedMod?.instability).toBe(0);

    const analysisMod = map.modules.find((m) => m.moduleId === "src/modules/analysis");
    expect(analysisMod?.fileCount).toBe(2);
    expect(analysisMod?.effectiveLines).toBe(160);
    expect(analysisMod?.internalEdgeCount).toBe(1);
    expect(analysisMod?.afferentCoupling).toBe(0);
    expect(analysisMod?.efferentCoupling).toBe(1);
    expect(analysisMod?.instability).toBe(1);
    expect(map.cycles).toHaveLength(0);
  });

  it("detects cross-module cycles via Tarjan and guards Ca + Ce === 0 against division by zero", () => {
    const files = [
      { path: wp("src/billing/invoice.ts"), effectiveLines: 90 },
      { path: wp("src/ledger/entry.ts"), effectiveLines: 80 },
      { path: wp("src/isolated/util.ts"), effectiveLines: 25 },
    ];
    const edges: DependencyEdge[] = [
      { from: wp("src/billing/invoice.ts"), to: wp("src/ledger/entry.ts"), kind: "runtime" },
      { from: wp("src/ledger/entry.ts"), to: wp("src/billing/invoice.ts"), kind: "runtime" },
    ];

    const map = computeModuleDependencyMap({ files, edges, moduleDepth: 2 });

    expect(map.cycles).toHaveLength(1);
    expect(map.cycles[0]?.modules).toEqual(["src/billing", "src/ledger"]);
    expect(map.cycles[0]?.runtimeEdgeCount).toBe(2);

    const billing = map.modules.find((m) => m.moduleId === "src/billing");
    const isolated = map.modules.find((m) => m.moduleId === "src/isolated");
    expect(billing?.inCycle).toBe(true);
    expect(billing?.afferentCoupling).toBe(1);
    expect(billing?.efferentCoupling).toBe(1);
    expect(billing?.instability).toBe(0.5);

    expect(isolated?.afferentCoupling).toBe(0);
    expect(isolated?.efferentCoupling).toBe(0);
    expect(isolated?.instability).toBe(0);
    expect(Number.isNaN(isolated?.instability)).toBe(false);
  });
});
