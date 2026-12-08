import { describe, expect, it } from "vitest";
import type { DeadCodeFinding } from "../../../src/languages/contracts/public.js";
import { assessArchitecture } from "../../../src/modules/analysis/public.js";
import type { AssessArchitectureInput } from "../../../src/modules/analysis/public.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function makeBaseInput(): AssessArchitectureInput {
  const orphan = wp("src/legacy/orphan.ts");
  const wip = wp("src/wip/draft.ts");
  const service = wp("src/core/service.ts");
  const pkgJson = wp("package.json");

  return {
    dependencyGraph: {
      graphGranularity: "file",
      hotspotFormula: "test",
      summary: {
        fileCount: 3,
        edgeCount: 1,
        runtimeEdgeCount: 1,
        typeOnlyEdgeCount: 0,
        cycleCount: 0,
        filesInCyclesCount: 0,
      },
      edges: [{ from: service, to: service, kind: "runtime" }],
      cycles: [],
      files: [
        { path: orphan, effectiveLines: 160, fanIn: 0, fanOut: 0, runtimeFanIn: 0, runtimeFanOut: 0, inCycle: false, hotspotScore: 5 },
        { path: wip, effectiveLines: 160, fanIn: 0, fanOut: 0, runtimeFanIn: 0, runtimeFanOut: 0, inCycle: false, hotspotScore: 5 },
        { path: service, effectiveLines: 80, fanIn: 3, fanOut: 1, runtimeFanIn: 3, runtimeFanOut: 1, inCycle: false, hotspotScore: 10 },
      ],
      hotspots: [],
    },
    unknowns: {
      summary: {
        total: 0,
        bySeverity: { blocking: 0, warning: 0, info: 0 },
        byCategory: {
          dynamic_import: 0,
          dynamic_execution: 0,
          metaprogramming: 0,
          unresolved_import: 0,
          type_bypass: 0,
          unsupported_syntax: 0,
          cross_language_boundary: 0,
          eval_call: 0,
          new_function: 0,
          explicit_any: 0,
        },
      },
      items: [],
      limitations: [],
    },
    architectureFitness: {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [
        {
          file: orphan,
          effectiveLines: 160,
          maxFunctionLines: 20,
          maxFunctionLinesName: "orphanFn",
          maxFunctionLinesLine: 1,
          maxCyclomaticComplexity: 4,
          maxComplexityFunctionName: "orphanFn",
          maxComplexityFunctionLine: 1,
        },
        {
          file: wip,
          effectiveLines: 160,
          maxFunctionLines: 20,
          maxFunctionLinesName: "wipFn",
          maxFunctionLinesLine: 1,
          maxCyclomaticComplexity: 4,
          maxComplexityFunctionName: "wipFn",
          maxComplexityFunctionLine: 1,
        },
        {
          file: service,
          effectiveLines: 80,
          maxFunctionLines: 18,
          maxFunctionLinesName: "serviceFn",
          maxFunctionLinesLine: 1,
          maxCyclomaticComplexity: 3,
          maxComplexityFunctionName: "serviceFn",
          maxComplexityFunctionLine: 1,
        },
      ],
    },
    relatedTestFilesByFile: {
      [orphan]: [],
      [wip]: [],
      [service]: [wp("tests/service.test.ts")],
      [pkgJson]: [],
    },
    evolution: {
      available: true,
      degradedReason: null,
      windowDays: 90,
      scannedCommitCount: 10,
      analyzedCommitCount: 10,
      skippedBulkCommitCount: 0,
      truncated: false,
      fileChurn: [
        {
          file: wip,
          commitCount: 3,
          addedLines: 140,
          deletedLines: 10,
          netLines: 130,
          totalChurnLines: 150,
          lastChangedAt: "2026-12-01T00:00:00.000Z",
          recencyScore: 0.9,
          churnScore: 30,
        },
        {
          file: service,
          commitCount: 2,
          addedLines: 40,
          deletedLines: 5,
          netLines: 35,
          totalChurnLines: 45,
          lastChangedAt: "2026-11-20T00:00:00.000Z",
          recencyScore: 0.7,
          churnScore: 18,
        },
      ],
      coChangePairs: [],
      limitations: [],
    },
    moduleDependencies: {
      moduleDepth: 2,
      modules: [],
      edges: [],
      cycles: [],
      summary: {
        moduleCount: 0,
        crossModuleEdgeCount: 0,
        internalEdgeCount: 0,
        moduleCycleCount: 0,
        averageInstability: 0,
      },
    },
  };
}

describe("modules/analysis deadCodeCollector (dead_code_bloat)", () => {
  it("prioritizes dormant zero-commit orphan files over recently edited files and aggregates symbols per file", () => {
    const base = makeBaseInput();
    const deadCodeFindings: DeadCodeFinding[] = [
      {
        tool: "knip",
        kind: "unused_file",
        file: wp("src/legacy/orphan.ts"),
        confidence: "high",
        message: "Unused file reported by knip.",
      },
      {
        tool: "knip",
        kind: "unused_file",
        file: wp("src/wip/draft.ts"),
        confidence: "high",
        message: "Unused file reported by knip.",
      },
      {
        tool: "knip",
        kind: "unused_export",
        file: wp("src/core/service.ts"),
        line: 14,
        symbolName: "legacyFormat",
        confidence: "high",
        message: "Unused export legacyFormat.",
      },
      {
        tool: "knip",
        kind: "unused_export",
        file: wp("src/core/service.ts"),
        line: 29,
        symbolName: "oldHelper",
        confidence: "medium",
        message: "Unused export oldHelper.",
      },
      {
        tool: "knip",
        kind: "unused_dependency",
        file: wp("package.json"),
        dependencyName: "left-pad",
        confidence: "high",
        message: "Unused dependency left-pad.",
      },
    ];

    const report = assessArchitecture({ ...base, deadCodeFindings });

    expect(report.summary.byCategory.dead_code_bloat).toBe(4);
    expect(report.deadCodeSummary).toEqual({
      totalFindings: 5,
      affectedFiles: 4,
      byKind: {
        unused_file: 2,
        unused_export: 2,
        unused_symbol: 0,
        unused_dependency: 1,
      },
      byTool: { knip: 5 },
    });

    const deadFindings = report.findings.filter((f) => f.category === "dead_code_bloat");
    const orphanDebt = deadFindings.find((f) => f.id === "debt:deadcode:src/legacy/orphan.ts");
    const wipDebt = deadFindings.find((f) => f.id === "debt:deadcode:src/wip/draft.ts");
    const serviceDebt = deadFindings.find((f) => f.id === "debt:deadcode:src/core/service.ts");
    const pkgDebt = deadFindings.find((f) => f.id === "debt:deadcode:package.json");

    expect(orphanDebt).toBeDefined();
    expect(wipDebt).toBeDefined();
    expect(serviceDebt).toBeDefined();
    expect(pkgDebt).toBeDefined();

    // Dormant 0-commit orphan file MUST outscore identically sized recently edited WIP file
    expect(orphanDebt!.priorityScore).toBeGreaterThan(wipDebt!.priorityScore);
    expect(orphanDebt!.evidence.dormantInEvolutionWindow).toBe(true);
    expect(orphanDebt!.evidence.churnCommits).toBe(0);
    expect(orphanDebt!.whyPrioritize).toContain("0 commits in 90d evolution window (dormant)");

    expect(wipDebt!.evidence.dormantInEvolutionWindow).toBe(false);
    expect(wipDebt!.evidence.churnCommits).toBe(3);
    expect(wipDebt!.whyPrioritize).toContain("3 commit(s) in 90d window");

    // Multiple unused exports in same file collapse to 1 debt finding with sorted symbols
    expect(serviceDebt!.evidence.deadCodeFindingCount).toBe(2);
    expect(serviceDebt!.evidence.deadCodeSymbols).toEqual(["legacyFormat", "oldHelper"]);
    expect(serviceDebt!.evidence.fanIn).toBe(3);

    expect(pkgDebt!.evidence.deadCodeKinds).toEqual(["unused_dependency"]);
    expect(pkgDebt!.evidence.deadCodeSymbols).toEqual(["left-pad"]);
  });

  it("produces zero changes to existing 6-category output when deadCodeFindings is omitted or empty", () => {
    const base = makeBaseInput();
    const baseline = assessArchitecture(base);
    const withEmpty = assessArchitecture({ ...base, deadCodeFindings: [] });

    expect(Object.keys(baseline.summary.byCategory)).toEqual([
      "cyclic_architecture",
      "complexity_hotspot",
      "evolution_churn_coupling",
      "untested_risk",
      "escape_hatch_erosion",
      "shared_contract_risk",
    ]);
    expect(baseline.deadCodeSummary).toBeUndefined();
    expect(withEmpty.findings).toEqual(baseline.findings);
    expect(withEmpty.summary).toEqual(baseline.summary);
    expect(withEmpty.deadCodeSummary?.totalFindings).toBe(0);
  });
});
