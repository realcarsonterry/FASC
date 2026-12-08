import { describe, expect, it } from "vitest";
import {
  assessArchitecture,
  buildRefactorPlan,
  computeEvolutionMetrics,
  computeModuleDependencyMap,
} from "../../../src/modules/analysis/public.js";
import type {
  ArchitectureFitnessSnapshot,
  DependencyGraphReport,
  ExternalEvidenceFinding,
  UnknownScanReport,
} from "../../../src/modules/analysis/public.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid test WorkspacePath: ${raw}`);
  return res.value;
}

function createEmptyUnknowns(): UnknownScanReport {
  return {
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
  };
}

describe("modules/analysis external findings fusion & work orders", () => {
  const hotUntested = wp("src/payments.ts");
  const coldTested = wp("src/leafFormatter.ts");
  const noteOnlyFile = wp("src/notes.ts");
  const coldTest = wp("tests/leafFormatter.test.ts");

  function buildFixture() {
    const dependencyGraph: DependencyGraphReport = {
      graphGranularity: "file",
      hotspotFormula: "test",
      summary: {
        fileCount: 3,
        edgeCount: 0,
        runtimeEdgeCount: 0,
        typeOnlyEdgeCount: 0,
        cycleCount: 0,
        filesInCyclesCount: 0,
      },
      edges: [],
      cycles: [],
      files: [
        {
          path: hotUntested,
          fanIn: 5,
          fanOut: 1,
          runtimeFanIn: 5,
          runtimeFanOut: 1,
          effectiveLines: 140,
          inCycle: false,
          hotspotScore: 22,
        },
        {
          path: coldTested,
          fanIn: 0,
          fanOut: 0,
          runtimeFanIn: 0,
          runtimeFanOut: 0,
          effectiveLines: 140,
          inCycle: false,
          hotspotScore: 14,
        },
        {
          path: noteOnlyFile,
          fanIn: 0,
          fanOut: 0,
          runtimeFanIn: 0,
          runtimeFanOut: 0,
          effectiveLines: 40,
          inCycle: false,
          hotspotScore: 4,
        },
      ],
      hotspots: [],
    };

    const architectureFitness: ArchitectureFitnessSnapshot = {
      cycleCount: 0,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [
        {
          file: hotUntested,
          effectiveLines: 140,
          maxFunctionLines: 40,
          maxFunctionLinesName: "charge",
          maxFunctionLinesLine: 1,
          maxCyclomaticComplexity: 8,
          maxComplexityFunctionName: "charge",
          maxComplexityFunctionLine: 1,
        },
        {
          file: coldTested,
          effectiveLines: 140,
          maxFunctionLines: 40,
          maxFunctionLinesName: "format",
          maxFunctionLinesLine: 1,
          maxCyclomaticComplexity: 8,
          maxComplexityFunctionName: "format",
          maxComplexityFunctionLine: 1,
        },
      ],
    };

    const changes = Array.from({ length: 6 }, (_, i) => ({
      commitSha: `sha-${i + 1}`,
      committedAtIso: `2026-12-0${i + 1}T10:00:00Z`,
      file: hotUntested,
      addedLines: 20,
      deletedLines: 5,
    }));

    const evolution = computeEvolutionMetrics({
      available: true,
      degradedReason: null,
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: 6,
      changes,
      referenceTimeIso: "2026-12-07T10:00:00Z",
    });

    const moduleDependencies = computeModuleDependencyMap({
      files: dependencyGraph.files,
      edges: dependencyGraph.edges,
    });

    const relatedTestFilesByFile: Readonly<Record<WorkspacePath, readonly WorkspacePath[]>> = {
      [hotUntested]: [],
      [coldTested]: [coldTest],
      [noteOnlyFile]: [],
    };

    return {
      dependencyGraph,
      architectureFitness,
      evolution,
      moduleDependencies,
      relatedTestFilesByFile,
      unknowns: createEmptyUnknowns(),
    };
  }

  it("ranks same-severity external finding on high-churn untested file strictly above low-churn tested leaf file and prepends wo-lock-ext-*", () => {
    const fx = buildFixture();
    const externalFindings: readonly ExternalEvidenceFinding[] = [
      {
        id: "codeql::sqli::cold::10",
        sourceTool: "CodeQL",
        ruleId: "js/sql-injection",
        severity: "error",
        category: "security",
        file: coldTested,
        line: 10,
        message: "SQL injection in leaf formatter",
        cweIds: ["CWE-89"],
      },
      {
        id: "codeql::sqli::hot::20",
        sourceTool: "CodeQL",
        ruleId: "js/sql-injection",
        severity: "error",
        category: "security",
        file: hotUntested,
        line: 20,
        message: "SQL injection in payments",
        cweIds: ["CWE-89"],
      },
      // Second finding on same hot file should deduplicate into a single wo-ext-* work order
      {
        id: "opengrep::weak-crypto::hot::45",
        sourceTool: "Opengrep",
        ruleId: "ts/weak-hash",
        severity: "warning",
        category: "security",
        file: hotUntested,
        line: 45,
        message: "Weak hash algorithm",
      },
      // Note-only finding should appear in assessment but not produce a high-risk work order
      {
        id: "ruff::style::notes::3",
        sourceTool: "ruff",
        ruleId: "N802",
        severity: "note",
        category: "maintainability",
        file: noteOnlyFile,
        line: 3,
        message: "Naming convention note",
      },
    ];

    const report = assessArchitecture({
      dependencyGraph: fx.dependencyGraph,
      unknowns: fx.unknowns,
      architectureFitness: fx.architectureFitness,
      relatedTestFilesByFile: fx.relatedTestFilesByFile,
      evolution: fx.evolution,
      moduleDependencies: fx.moduleDependencies,
      externalFindings,
    });

    expect(report.summary.byCategory.external_finding).toBe(3);
    expect(report.externalFindingsSummary).toEqual({
      totalFindings: 4,
      affectedFiles: 3,
      bySeverity: { error: 2, warning: 1, note: 1 },
      byCategory: { security: 3, reliability: 0, maintainability: 1, unknown: 0 },
      byTool: { CodeQL: 2, Opengrep: 1, ruff: 1 },
    });

    const hotDebt = report.findings.find(
      (f) => f.category === "external_finding" && f.files.includes(hotUntested),
    );
    const coldDebt = report.findings.find(
      (f) => f.category === "external_finding" && f.files.includes(coldTested),
    );
    expect(hotDebt).toBeDefined();
    expect(coldDebt).toBeDefined();
    expect(hotDebt!.priorityScore).toBeGreaterThan(coldDebt!.priorityScore);
    expect(hotDebt!.evidence.externalFindingCount).toBe(2);
    expect(hotDebt!.evidence.externalTools).toEqual(["CodeQL", "Opengrep"]);

    const plan = buildRefactorPlan({
      dependencyGraph: fx.dependencyGraph,
      unknowns: fx.unknowns,
      architectureFitness: fx.architectureFitness,
      relatedTestFilesByFile: fx.relatedTestFilesByFile,
      evolution: fx.evolution,
      externalFindings,
    });

    const extOrders = plan.workOrders.filter(
      (o) => o.orderId.startsWith("wo-ext-") || o.orderId.startsWith("wo-lock-ext-"),
    );
    // hotUntested gets wo-lock-ext-1 + wo-ext-1; coldTested (has test) gets wo-ext-2; noteOnlyFile gets none
    expect(extOrders.map((o) => o.orderId)).toEqual(["wo-lock-ext-1", "wo-ext-1", "wo-ext-2"]);
    expect(extOrders[0]?.recommendedMode).toBe("lock_behavior");
    expect(extOrders[0]?.targetFiles).toEqual([hotUntested]);
    expect(extOrders[1]?.targetFiles).toEqual([hotUntested]);
    expect(extOrders[1]?.prerequisites).toContain("wo-lock-ext-1");
    expect(extOrders[2]?.targetFiles).toEqual([coldTested]);
    expect(extOrders[2]?.prerequisites).toEqual([]);
    expect(extOrders[1]!.priorityScore!).toBeGreaterThan(extOrders[2]!.priorityScore!);
  });

  it("preserves byte-identical output and omits external_finding / externalFindingsSummary when externalFindings is omitted", () => {
    const fx = buildFixture();
    const report = assessArchitecture({
      dependencyGraph: fx.dependencyGraph,
      unknowns: fx.unknowns,
      architectureFitness: fx.architectureFitness,
      relatedTestFilesByFile: fx.relatedTestFilesByFile,
      evolution: fx.evolution,
      moduleDependencies: fx.moduleDependencies,
    });

    expect("externalFindingsSummary" in report).toBe(false);
    expect("external_finding" in report.summary.byCategory).toBe(false);
    expect(Object.keys(report.summary.byCategory)).toEqual([
      "cyclic_architecture",
      "complexity_hotspot",
      "evolution_churn_coupling",
      "untested_risk",
      "escape_hatch_erosion",
      "shared_contract_risk",
    ]);

    const plan = buildRefactorPlan({
      dependencyGraph: fx.dependencyGraph,
      unknowns: fx.unknowns,
      architectureFitness: fx.architectureFitness,
      relatedTestFilesByFile: fx.relatedTestFilesByFile,
      evolution: fx.evolution,
    });
    expect(plan.workOrders.some((o) => o.orderId.includes("ext"))).toBe(false);
  });
});
