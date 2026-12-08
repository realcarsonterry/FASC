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
  UnknownScanReport,
} from "../../../src/modules/analysis/public.js";
import type { ProjectUnitId } from "../../../src/shared/languageId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid test WorkspacePath: ${raw}`);
  return res.value;
}

function makeCx(file: WorkspacePath, effectiveLines: number, maxFunctionLines: number, maxCyclomaticComplexity: number) {
  return {
    file,
    effectiveLines,
    maxFunctionLines,
    maxFunctionLinesName: "main",
    maxFunctionLinesLine: 1,
    maxCyclomaticComplexity,
    maxComplexityFunctionName: "main",
    maxComplexityFunctionLine: 1,
  };
}

function createEmptyUnknowns(): UnknownScanReport {
  return {
    summary: {
      total: 0,
      bySeverity: { blocking: 0, warning: 0, info: 0 },
      byCategory: {
        dynamic_import: 0, dynamic_execution: 0, metaprogramming: 0, unresolved_import: 0,
        type_bypass: 0, unsupported_syntax: 0, cross_language_boundary: 0,
        eval_call: 0, new_function: 0, explicit_any: 0,
      },
    },
    items: [],
    limitations: [],
  };
}

describe("architectureAssessment & evolution-calibrated priority", () => {
  it("ranks high-churn + 0-test file strictly above an identically complex 0-change dormant file in both assessment and plan workOrders", () => {
    const dormantFile = wp("src/legacyDormant.ts");
    const activeFile = wp("src/activeHotspot.ts");
    const peerPy = wp("backend/orders.py");
    const cycleA = wp("src/cycleA.ts");
    const cycleB = wp("src/cycleB.ts");
    const testForDormant = wp("tests/legacyDormant.test.ts");

    const dependencyGraph: DependencyGraphReport = {
      graphGranularity: "file",
      hotspotFormula: "test",
      summary: { fileCount: 4, edgeCount: 2, runtimeEdgeCount: 2, typeOnlyEdgeCount: 0, cycleCount: 1, filesInCyclesCount: 2 },
      edges: [
        { from: cycleA, to: cycleB, kind: "runtime" },
        { from: cycleB, to: cycleA, kind: "runtime" },
      ],
      cycles: [{ id: "cycle:src/cycleA.ts#2", files: [cycleA, cycleB], isSelfLoop: false, edgeCount: 2, runtimeEdgeCount: 2, typeOnlyEdgeCount: 0 }],
      files: [
        { path: dormantFile, fanIn: 1, fanOut: 1, runtimeFanIn: 1, runtimeFanOut: 1, effectiveLines: 220, inCycle: false, hotspotScore: 27 },
        { path: activeFile, fanIn: 1, fanOut: 1, runtimeFanIn: 1, runtimeFanOut: 1, effectiveLines: 220, inCycle: false, hotspotScore: 27 },
        { path: cycleA, fanIn: 1, fanOut: 1, runtimeFanIn: 1, runtimeFanOut: 1, effectiveLines: 60, inCycle: true, hotspotScore: 21 },
        { path: cycleB, fanIn: 1, fanOut: 1, runtimeFanIn: 1, runtimeFanOut: 1, effectiveLines: 60, inCycle: true, hotspotScore: 21 },
      ],
      hotspots: [],
    };

    const architectureFitness: ArchitectureFitnessSnapshot = {
      cycleCount: 1,
      cycles: dependencyGraph.cycles,
      escapeHatches: [
        { category: "type_bypass", rawKind: "explicit_any", file: activeFile, position: { line: 10, column: 5 }, detail: "explicit any" },
      ],
      fileComplexity: [
        makeCx(dormantFile, 220, 85, 18),
        makeCx(activeFile, 220, 85, 18),
        makeCx(cycleA, 60, 20, 4),
        makeCx(cycleB, 60, 20, 4),
      ],
    };

    const changes = Array.from({ length: 5 }, (_, i) => [
      { commitSha: `c${i + 1}`, committedAtIso: `2026-12-0${i + 1}T10:00:00Z`, file: activeFile, addedLines: 15, deletedLines: 5 },
      { commitSha: `c${i + 1}`, committedAtIso: `2026-12-0${i + 1}T10:00:00Z`, file: peerPy, addedLines: 12, deletedLines: 3 },
    ]).flat();

    const evolution = computeEvolutionMetrics({
      available: true,
      degradedReason: null,
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: 5,
      changes,
      referenceTimeIso: "2026-12-06T10:00:00Z",
    });

    const moduleDependencies = computeModuleDependencyMap({
      files: dependencyGraph.files,
      edges: dependencyGraph.edges,
    });

    const relatedTestFilesByFile: Record<WorkspacePath, readonly WorkspacePath[]> = {
      [dormantFile]: [testForDormant],
      [activeFile]: [],
      [cycleA]: [],
      [cycleB]: [],
    };

    const report = assessArchitecture({
      dependencyGraph,
      unknowns: createEmptyUnknowns(),
      architectureFitness,
      relatedTestFilesByFile,
      evolution,
      moduleDependencies,
      contractImpacts: [
        { assetPath: wp("contracts/orders.yaml"), assetKind: "openapi", projectId: "typescript:frontend" as ProjectUnitId, file: activeFile, confidence: "deterministic", matchedSymbol: "/orders" },
        { assetPath: wp("contracts/orders.yaml"), assetKind: "openapi", projectId: "python:backend" as ProjectUnitId, file: peerPy, confidence: "inferred", matchedSymbol: "/orders" },
      ],
    });

    // All 6 debt categories detected with quantified evidence & whyPrioritize
    expect(report.summary.byCategory.cyclic_architecture).toBeGreaterThanOrEqual(1);
    expect(report.summary.byCategory.complexity_hotspot).toBe(2);
    expect(report.summary.byCategory.evolution_churn_coupling).toBeGreaterThanOrEqual(1);
    expect(report.summary.byCategory.untested_risk).toBeGreaterThanOrEqual(1);
    expect(report.summary.byCategory.escape_hatch_erosion).toBe(1);
    expect(report.summary.byCategory.shared_contract_risk).toBe(1);

    for (const f of report.findings) {
      expect(f.whyPrioritize.length).toBeGreaterThan(10);
    }

    const activeHotspot = report.findings.find((f) => f.category === "complexity_hotspot" && f.files.includes(activeFile));
    const dormantHotspot = report.findings.find((f) => f.category === "complexity_hotspot" && f.files.includes(dormantFile));
    expect(activeHotspot).toBeDefined();
    expect(dormantHotspot).toBeDefined();
    expect(activeHotspot!.priorityScore).toBeGreaterThan(dormantHotspot!.priorityScore);

    // Also verify buildRefactorPlan workOrder calibration ranks activeFile ahead of dormantFile
    const plan = buildRefactorPlan({
      dependencyGraph,
      unknowns: createEmptyUnknowns(),
      architectureFitness,
      relatedTestFilesByFile,
      evolution,
    });
    const safeOrders = plan.workOrders.filter((o) => o.targetFiles.includes(activeFile) || o.targetFiles.includes(dormantFile));
    expect(safeOrders.length).toBeGreaterThanOrEqual(2);
    expect(safeOrders[0]?.targetFiles).toEqual([activeFile]);
    expect(safeOrders[0]?.recommendedMode).toBe("lock_behavior");
  });

  it("falls back honestly to static-only scoring and records limitations when Git history is unavailable", () => {
    const fileA = wp("src/a.ts");
    const dependencyGraph: DependencyGraphReport = {
      graphGranularity: "file",
      hotspotFormula: "test",
      summary: { fileCount: 1, edgeCount: 0, runtimeEdgeCount: 0, typeOnlyEdgeCount: 0, cycleCount: 0, filesInCyclesCount: 0 },
      edges: [],
      cycles: [],
      files: [{ path: fileA, fanIn: 0, fanOut: 0, runtimeFanIn: 0, runtimeFanOut: 0, effectiveLines: 210, inCycle: false, hotspotScore: 21 }],
      hotspots: [],
    };
    const evolution = computeEvolutionMetrics({
      available: false,
      degradedReason: "NOT_A_GIT_REPOSITORY",
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: 0,
      changes: [],
    });
    const moduleDependencies = computeModuleDependencyMap({ files: dependencyGraph.files, edges: [] });
    const report = assessArchitecture({
      dependencyGraph,
      unknowns: createEmptyUnknowns(),
      architectureFitness: { cycleCount: 0, cycles: [], escapeHatches: [], fileComplexity: [makeCx(fileA, 210, 90, 16)] },
      relatedTestFilesByFile: { [fileA]: [] },
      evolution,
      moduleDependencies,
    });

    expect(report.summary.evolutionAvailable).toBe(false);
    expect(report.summary.byCategory.evolution_churn_coupling).toBe(0);
    expect(report.summary.byCategory.complexity_hotspot).toBe(1);
    expect(report.limitations.some((l) => l.includes("NOT_A_GIT_REPOSITORY"))).toBe(true);
  });

  it("ignores non-code docs/lockfiles in evolution debt and avoids flagging healthy high-fanIn shared utilities as complexity hotspots", () => {
    const sharedUtil = wp("src/shared/workspacePath.ts");
    const appFile = wp("src/composition/createApplication.ts");
    const progressMd = wp("PROGRESS.md");
    const archMd = wp("ARCHITECTURE.md");
    const lockJson = wp("package-lock.json");

    const dependencyGraph: DependencyGraphReport = {
      graphGranularity: "file",
      hotspotFormula: "test",
      summary: { fileCount: 2, edgeCount: 1, runtimeEdgeCount: 1, typeOnlyEdgeCount: 0, cycleCount: 0, filesInCyclesCount: 0 },
      edges: [{ from: appFile, to: sharedUtil, kind: "runtime" }],
      cycles: [],
      files: [
        { path: sharedUtil, fanIn: 60, fanOut: 1, runtimeFanIn: 40, runtimeFanOut: 1, effectiveLines: 200, inCycle: false, hotspotScore: 202 },
        { path: appFile, fanIn: 1, fanOut: 10, runtimeFanIn: 1, runtimeFanOut: 10, effectiveLines: 150, inCycle: false, hotspotScore: 38 },
      ],
      hotspots: [],
    };
    const changes = Array.from({ length: 6 }, (_, i) => [
      { commitSha: `d${i + 1}`, committedAtIso: `2026-12-0${i + 1}T10:00:00Z`, file: progressMd, addedLines: 30, deletedLines: 5 },
      { commitSha: `d${i + 1}`, committedAtIso: `2026-12-0${i + 1}T10:00:00Z`, file: archMd, addedLines: 20, deletedLines: 2 },
      { commitSha: `d${i + 1}`, committedAtIso: `2026-12-0${i + 1}T10:00:00Z`, file: lockJson, addedLines: 100, deletedLines: 50 },
      { commitSha: `d${i + 1}`, committedAtIso: `2026-12-0${i + 1}T10:00:00Z`, file: appFile, addedLines: 10, deletedLines: 2 },
    ]).flat();

    const evolution = computeEvolutionMetrics({
      available: true,
      degradedReason: null,
      windowDays: 90,
      maxCommits: 500,
      scannedCommitCount: 6,
      changes,
      referenceTimeIso: "2026-12-07T10:00:00Z",
    });
    expect(evolution.coChangePairs).toHaveLength(0);

    const moduleDependencies = computeModuleDependencyMap({
      files: dependencyGraph.files,
      edges: dependencyGraph.edges,
    });
    const report = assessArchitecture({
      dependencyGraph,
      unknowns: createEmptyUnknowns(),
      architectureFitness: {
        cycleCount: 0,
        cycles: [],
        escapeHatches: [],
        fileComplexity: [makeCx(sharedUtil, 200, 35, 9), makeCx(appFile, 150, 40, 8)],
      },
      relatedTestFilesByFile: {
        [sharedUtil]: [wp("tests/shared/workspacePath.test.ts")],
        [appFile]: [wp("tests/composition/app.test.ts")],
      },
      evolution,
      moduleDependencies,
    });

    expect(report.summary.byCategory.complexity_hotspot).toBe(0);
    expect(report.findings.some((f) => f.files.includes(progressMd) || f.files.includes(archMd) || f.files.includes(lockJson))).toBe(false);
  });
});
