import { describe, expect, it } from "vitest";
import {
  calculateHotspotScore,
  computeDependencyGraphReport,
  countEffectiveLines,
} from "../../../src/modules/analysis/domain/metrics.js";
import { findStronglyConnectedCycles } from "../../../src/modules/analysis/domain/tarjan.js";
import type { DependencyEdge } from "../../../src/modules/analysis/domain/types.js";
import { buildUnknownScanReport } from "../../../src/modules/analysis/domain/unknowns.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`Invalid test WorkspacePath: ${raw}`);
  }
  return result.value;
}

describe("analysis domain: Tarjan SCC", () => {
  it("returns no cycles for an empty graph or single isolated node", () => {
    expect(findStronglyConnectedCycles([], [])).toEqual([]);
    expect(findStronglyConnectedCycles([wp("src/only.ts")], [])).toEqual([]);
  });

  it("detects a self-loop accurately", () => {
    const a = wp("src/self.ts");
    const cycles = findStronglyConnectedCycles([a], [{ from: a, to: a, kind: "runtime" }]);
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toEqual({
      id: "cycle:src/self.ts#1",
      files: [a],
      isSelfLoop: true,
      edgeCount: 1,
      runtimeEdgeCount: 1,
      typeOnlyEdgeCount: 0,
    });
  });

  it("returns no cycles for a diamond DAG", () => {
    const a = wp("src/a.ts");
    const b = wp("src/b.ts");
    const c = wp("src/c.ts");
    const d = wp("src/d.ts");
    const edges: DependencyEdge[] = [
      { from: a, to: b, kind: "runtime" },
      { from: a, to: c, kind: "type-only" },
      { from: b, to: d, kind: "runtime" },
      { from: c, to: d, kind: "runtime" },
    ];
    expect(findStronglyConnectedCycles([a, b, c, d], edges)).toEqual([]);
  });

  it("detects multiple cycles and produces order-independent deterministic output", () => {
    const a = wp("src/a.ts");
    const b = wp("src/b.ts");
    const c = wp("src/c.ts");
    const d = wp("src/d.ts");
    const e = wp("src/e.ts");
    const dag = wp("src/dag.ts");

    const orderedNodes = [a, b, c, d, e, dag];
    const orderedEdges: DependencyEdge[] = [
      { from: a, to: b, kind: "runtime" },
      { from: b, to: a, kind: "type-only" },
      { from: c, to: d, kind: "runtime" },
      { from: d, to: e, kind: "runtime" },
      { from: e, to: c, kind: "runtime" },
      { from: dag, to: a, kind: "runtime" },
      { from: b, to: c, kind: "runtime" },
    ];

    const reversedNodes = [...orderedNodes].reverse();
    const shuffledEdges = [...orderedEdges].reverse();

    const firstRun = findStronglyConnectedCycles(orderedNodes, orderedEdges);
    const secondRun = findStronglyConnectedCycles(reversedNodes, shuffledEdges);

    expect(firstRun).toEqual(secondRun);
    expect(firstRun).toEqual([
      {
        id: "cycle:src/a.ts#2",
        files: [a, b],
        isSelfLoop: false,
        edgeCount: 2,
        runtimeEdgeCount: 1,
        typeOnlyEdgeCount: 1,
      },
      {
        id: "cycle:src/c.ts#3",
        files: [c, d, e],
        isSelfLoop: false,
        edgeCount: 3,
        runtimeEdgeCount: 3,
        typeOnlyEdgeCount: 0,
      },
    ]);
  });
});

describe("analysis domain: metrics and unknowns", () => {
  it("counts effective lines excluding blank lines and single/multi-line comments", () => {
    const source = [
      "// header comment",
      "",
      "/* multi-line",
      "   comment body */",
      "export const a = 1;",
      "export const b = 2; // inline comment",
      "/* inline block */ export const c = 3;",
      "   ",
    ].join("\n");

    expect(countEffectiveLines(source)).toBe(3);
  });

  it("computes fanIn, fanOut, runtime degrees, cycle membership, and hotspot scores", () => {
    const a = wp("src/a.ts");
    const b = wp("src/b.ts");
    const c = wp("src/c.ts");

    const report = computeDependencyGraphReport({
      nodes: [c, a, b],
      edges: [
        { from: a, to: b, kind: "runtime" },
        { from: a, to: b, kind: "type-only" },
        { from: b, to: a, kind: "runtime" },
        { from: c, to: a, kind: "type-only" },
      ],
      effectiveLinesByFile: new Map([
        [a, 50],
        [b, 20],
        [c, 10],
      ]),
    });

    expect(report.summary).toEqual({
      fileCount: 3,
      edgeCount: 4,
      runtimeEdgeCount: 2,
      typeOnlyEdgeCount: 2,
      cycleCount: 1,
      filesInCyclesCount: 2,
    });

    const aMetrics = report.files.find((entry) => entry.path === a);
    expect(aMetrics).toEqual({
      path: a,
      fanIn: 2,
      fanOut: 1,
      runtimeFanIn: 1,
      runtimeFanOut: 1,
      effectiveLines: 50,
      inCycle: true,
      hotspotScore: calculateHotspotScore(50, 2, 1, true),
    });
    expect(report.hotspots[0]?.path).toBe(a);
  });

  it("sorts unknowns deterministically and generates stable non-random IDs", () => {
    const f1 = wp("src/z.ts");
    const f2 = wp("src/a.ts");

    const input = [
      {
        category: "explicit_any" as const,
        severity: "warning" as const,
        file: f1,
        position: { line: 10, column: 5 },
        reason: "Explicit any",
        impact: "Weakens types",
        suggestedAction: "Replace any",
      },
      {
        category: "dynamic_import" as const,
        severity: "blocking" as const,
        file: f2,
        position: { line: 4, column: 3 },
        reason: "Dynamic import",
        impact: "Hidden edge",
        suggestedAction: "Use static map",
      },
      {
        category: "explicit_any" as const,
        severity: "warning" as const,
        file: f1,
        position: { line: 10, column: 5 },
        reason: "Second finding at same location",
        impact: "Weakens types",
        suggestedAction: "Replace any",
      },
    ];

    const run1 = buildUnknownScanReport(input);
    const run2 = buildUnknownScanReport([...input].reverse());

    expect(run1).toEqual(run2);
    expect(run1.items.map((item) => item.id)).toEqual([
      "dynamic_import:src/a.ts:4:3",
      "explicit_any:src/z.ts:10:5",
      "explicit_any:src/z.ts:10:5#2",
    ]);
    expect(run1.summary.bySeverity.blocking).toBe(1);
    expect(run1.summary.bySeverity.warning).toBe(2);
    expect(run1.limitations.length).toBeGreaterThan(0);
  });
});
