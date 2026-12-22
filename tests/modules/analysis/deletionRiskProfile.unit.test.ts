import { describe, expect, it } from "vitest";
import { assessFileDeletionRisks } from "../../../src/modules/analysis/public.js";
import type { DependencyGraphReport, ResidualUnknown } from "../../../src/modules/analysis/public.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string) {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid path in test: ${raw}`);
  }
  return result.value;
}

function makeGraph(
  files: readonly string[],
  edges: readonly { readonly from: string; readonly to: string; readonly kind: "runtime" | "type-only" }[],
): DependencyGraphReport {
  return {
    graphGranularity: "file",
    hotspotFormula: "test",
    summary: {
      fileCount: files.length,
      edgeCount: edges.length,
      runtimeEdgeCount: edges.filter((e) => e.kind === "runtime").length,
      typeOnlyEdgeCount: edges.filter((e) => e.kind === "type-only").length,
      cycleCount: 0,
      filesInCyclesCount: 0,
    },
    edges: edges.map((e) => ({ from: wp(e.from), to: wp(e.to), kind: e.kind })),
    cycles: [],
    files: files.map((file) => ({
      path: wp(file),
      fanIn: edges.filter((e) => e.to === file).length,
      fanOut: edges.filter((e) => e.from === file).length,
      runtimeFanIn: edges.filter((e) => e.to === file && e.kind === "runtime").length,
      runtimeFanOut: edges.filter((e) => e.from === file && e.kind === "runtime").length,
      effectiveLines: 10,
      inCycle: false,
      hotspotScore: 1,
    })),
    hotspots: [],
  };
}

function makeUnknown(
  overrides: Omit<Partial<ResidualUnknown>, "file"> & { readonly id: string; readonly file: string },
): ResidualUnknown {
  return {
    id: overrides.id,
    category: overrides.category ?? "eval_call",
    ...(overrides.rawCategory !== undefined ? { rawCategory: overrides.rawCategory } : {}),
    severity: overrides.severity ?? "blocking",
    file: wp(overrides.file),
    position: overrides.position ?? { line: 1, column: 1 },
    reason: overrides.reason ?? "Dynamic construct.",
    impact: overrides.impact ?? "Static graph incomplete.",
    suggestedAction: overrides.suggestedAction ?? "Review manually.",
  };
}

describe("assessFileDeletionRisks (M31 31.4 / D-11)", () => {
  it("flags zero-incoming-reference files with eval as requiring human approval", () => {
    const graph = makeGraph(["src/index.ts", "src/legacy/deadEval.ts"], []);
    const unknowns = [
      makeUnknown({
        id: "eval_call:src/legacy/deadEval.ts:10:3",
        category: "eval_call",
        rawCategory: "eval_call",
        severity: "blocking",
        file: "src/legacy/deadEval.ts",
      }),
    ];

    const profiles = assessFileDeletionRisks({
      targetFiles: [wp("src/legacy/deadEval.ts")],
      dependencyGraph: graph,
      unknowns,
    });

    expect(profiles).toHaveLength(1);
    const profile = profiles[0]!;
    expect(profile.consumers).toEqual([]);
    expect(profile.isZeroIncomingReferences).toBe(true);
    expect(profile.entryRole).toBe("standard");
    expect(profile.riskReasons).toEqual(["blocking_unknown_eval"]);
    expect(profile.requiresHumanApproval).toBe(true);
  });

  it("flags reflection/metaprogramming, dynamic entry, config/plugin, project dynamic imports, and incomplete graph coverage conservatively", () => {
    const graph = makeGraph(
      [
        "src/reflector.ts",
        "plugins/customPlugin.ts",
        "config/runtime.config.ts",
        "src/loader.ts",
        "src/cleanTarget.ts",
      ],
      [{ from: "src/loader.ts", to: "src/reflector.ts", kind: "runtime" }],
    );
    const unknowns = [
      makeUnknown({
        id: "ts_reflect_call:src/reflector.ts:4:1",
        category: "metaprogramming",
        rawCategory: "ts_reflect_call",
        severity: "warning",
        file: "src/reflector.ts",
      }),
      makeUnknown({
        id: "dynamic_import:src/loader.ts:2:5",
        category: "dynamic_import",
        rawCategory: "dynamic_import",
        severity: "blocking",
        file: "src/loader.ts",
      }),
    ];

    const profiles = assessFileDeletionRisks({
      targetFiles: [
        wp("src/reflector.ts"),
        wp("plugins/customPlugin.ts"),
        wp("config/runtime.config.ts"),
        wp("src/cleanTarget.ts"),
        wp("src/unindexed.ts"),
      ],
      dependencyGraph: graph,
      unknowns,
    });

    const byFile = new Map(profiles.map((p) => [p.file, p]));
    expect(byFile.get(wp("src/reflector.ts"))?.consumers).toEqual(["src/loader.ts"]);
    expect(byFile.get(wp("src/reflector.ts"))?.riskReasons).toEqual([
      "project_dynamic_import_uncertainty",
      "reflection_or_metaprogramming",
    ]);
    expect(byFile.get(wp("plugins/customPlugin.ts"))?.entryRole).toBe("dynamic_entry");
    expect(byFile.get(wp("plugins/customPlugin.ts"))?.riskReasons).toContain("dynamic_entry_role");
    expect(byFile.get(wp("config/runtime.config.ts"))?.entryRole).toBe("config_or_plugin");
    expect(byFile.get(wp("config/runtime.config.ts"))?.riskReasons).toContain("config_or_plugin_role");
    expect(byFile.get(wp("src/cleanTarget.ts"))?.riskReasons).toEqual([
      "project_dynamic_import_uncertainty",
    ]);
    expect(byFile.get(wp("src/unindexed.ts"))?.riskReasons).toContain("graph_coverage_incomplete");
  });

  it("allows clean standard files inside graph coverage without extra approval when no dynamic risks exist", () => {
    const graph = makeGraph(["src/index.ts", "src/helper.ts"], [
      { from: "src/index.ts", to: "src/helper.ts", kind: "runtime" },
    ]);

    const profiles = assessFileDeletionRisks({
      targetFiles: [wp("src/helper.ts")],
      dependencyGraph: graph,
      unknowns: [],
    });

    expect(profiles[0]?.consumers).toEqual(["src/index.ts"]);
    expect(profiles[0]?.runtimeConsumerCount).toBe(1);
    expect(profiles[0]?.entryRole).toBe("standard");
    expect(profiles[0]?.riskReasons).toEqual([]);
    expect(profiles[0]?.requiresHumanApproval).toBe(false);
  });
});
