import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatSafeRefactorOutcomeText } from "../../../src/adapters/cli/refactorFormatter.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import { buildManagedLanguageRegistry } from "../../../src/composition/createLanguageAdapters.js";
import { createStorageBackends } from "../../../src/composition/createStorageBackends.js";
import { createWorkflowPorts } from "../../../src/composition/createWorkflowPorts.js";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import { TYPESCRIPT_LANGUAGE_ID } from "../../../src/languages/typescript/public.js";
import { createSandboxManager } from "../../../src/modules/sandbox/public.js";
import {
  DEFAULT_ARCHITECTURE_FITNESS_POLICY,
  evaluateArchitectureFitnessDiff,
} from "../../../src/modules/verification/public.js";
import type { VerificationArchitectureFitnessSnapshot } from "../../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import type { SymbolId } from "../../../src/shared/symbolId.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import {
  executeSafeRefactorStep,
  planCompositeChangeset,
} from "../../../src/workflows/execute-safe-step/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  }
});

function wp(raw: string): WorkspacePath {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(`Invalid path: ${raw}`);
  return res.value;
}

function sym(raw: string): SymbolId {
  return raw as SymbolId;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function assertNoOrphanWorktrees(repoDir: string, managedTempRoot: string): void {
  const porcelain = git(repoDir, ["worktree", "list", "--porcelain"]);
  const worktreeEntries = porcelain
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "));
  expect(worktreeEntries).toHaveLength(1);
  if (fs.existsSync(managedTempRoot)) {
    const leftovers = fs
      .readdirSync(managedTempRoot)
      .filter((name) => name.includes("worktree") || name.startsWith("wt-"));
    expect(leftovers).toEqual([]);
  }
}

function snapshotRepo(rootDir: string): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else map.set(path.relative(rootDir, abs), fs.readFileSync(abs));
    }
  };
  walk(rootDir);
  return map;
}

function createTempTsGitRepo(files: Readonly<Record<string, string>>): {
  readonly repoDir: string;
  readonly managedTempRoot: string;
  readonly initialSha: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-m33-t13-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const managedTempRoot = path.join(baseDir, "sandbox-temp");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(managedTempRoot, { recursive: true });

  const defaults: Record<string, string> = {
    "package.json": JSON.stringify(
      {
        name: "m33-t13-fixture",
        version: "1.0.0",
        type: "module",
        exports: { ".": "./src/index.ts" },
        scripts: { test: "node test/behavior.test.mjs" },
      },
      null,
      2,
    ),
    "tsconfig.json": JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*"],
      },
      null,
      2,
    ),
    "test/behavior.test.mjs": "import assert from 'node:assert/strict'; assert.equal(1 + 1, 2);\n",
    ...files,
  };

  for (const [rel, content] of Object.entries(defaults)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "FASC T13 Bot"]);
  git(repoDir, ["config", "user.email", "t13@example.com"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "initial"]);
  const initialSha = git(repoDir, ["rev-parse", "HEAD"]);
  return { repoDir, managedTempRoot, initialSha };
}

const PRICING_TYPES_SOURCE = [
  "export interface OrderInput {",
  "  readonly subtotal: number;",
  "  readonly tier: 'bronze' | 'silver' | 'gold' | 'vip';",
  "  readonly country: 'US' | 'EU' | 'JP';",
  "  readonly isHoliday: boolean;",
  "  readonly coupon: string | null;",
  "}",
  "",
].join("\n");

const COMPLEX_PRICING_SOURCE = [
  "import type { OrderInput } from './pricingTypes.js';",
  "export type { OrderInput };",
  "",
  "export function calculateOrderTotal(order: OrderInput): number {",
  "  let discount = 0;",
  "  if (order.tier === 'vip') {",
  "    discount = order.subtotal > 500 ? 0.25 : 0.2;",
  "  } else if (order.tier === 'gold') {",
  "    discount = order.subtotal > 300 ? 0.15 : 0.1;",
  "  } else if (order.tier === 'silver') {",
  "    discount = 0.05;",
  "  }",
  "  if (order.isHoliday && order.subtotal > 100) {",
  "    discount += 0.05;",
  "  }",
  "  if (order.coupon === 'SAVE10') {",
  "    discount += 0.1;",
  "  } else if (order.coupon === 'SAVE5') {",
  "    discount += 0.05;",
  "  }",
  "  const discounted = order.subtotal * Math.max(0.5, 1 - discount);",
  "  let taxRate = 0.08;",
  "  if (order.country === 'EU') {",
  "    taxRate = 0.2;",
  "  } else if (order.country === 'JP') {",
  "    taxRate = 0.1;",
  "  }",
  "  return Math.round(discounted * (1 + taxRate) * 100) / 100;",
  "}",
  "",
].join("\n");

const EXTRACTED_PRICING_HELPERS = [
  "import type { OrderInput } from './pricingTypes.js';",
  "",
  "export function computeDiscountRate(order: OrderInput): number {",
  "  let discount = 0;",
  "  if (order.tier === 'vip') discount = order.subtotal > 500 ? 0.25 : 0.2;",
  "  else if (order.tier === 'gold') discount = order.subtotal > 300 ? 0.15 : 0.1;",
  "  else if (order.tier === 'silver') discount = 0.05;",
  "  if (order.isHoliday && order.subtotal > 100) discount += 0.05;",
  "  if (order.coupon === 'SAVE10') discount += 0.1;",
  "  else if (order.coupon === 'SAVE5') discount += 0.05;",
  "  return discount;",
  "}",
  "",
  "export function resolveTaxRate(country: OrderInput['country']): number {",
  "  if (country === 'EU') return 0.2;",
  "  if (country === 'JP') return 0.1;",
  "  return 0.08;",
  "}",
  "",
].join("\n");

const SIMPLIFIED_PRICING_SOURCE = [
  "import { computeDiscountRate, resolveTaxRate } from './pricingHelpers.js';",
  "import type { OrderInput } from './pricingTypes.js';",
  "export type { OrderInput };",
  "",
  "export function calculateOrderTotal(order: OrderInput): number {",
  "  const discount = computeDiscountRate(order);",
  "  const discounted = order.subtotal * Math.max(0.5, 1 - discount);",
  "  const taxRate = resolveTaxRate(order.country);",
  "  return Math.round(discounted * (1 + taxRate) * 100) / 100;",
  "}",
  "",
].join("\n");

const EXEC_AUTH = {
  granted: true as const,
  scope: "project_test_execution" as const,
  grantedBy: "test:task13",
  reason: "Run isolated composite refactoring verification tests.",
};

describe("Task 13 Part 1: StructuralGoal anti-cheat verification (33.6)", () => {
  const baseSnapshot: VerificationArchitectureFitnessSnapshot = {
    cycleCount: 1,
    cycles: [{ id: "cyc-1", files: [wp("src/a/x.ts"), wp("src/b/y.ts")] }],
    escapeHatches: [],
    fileComplexity: [],
    dependencyEdges: [
      { from: wp("src/a/x.ts"), to: wp("src/b/y.ts") },
      { from: wp("src/b/y.ts"), to: wp("src/a/x.ts") },
    ],
    symbolMetrics: [
      {
        symbolId: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        file: wp("src/a/x.ts"),
        name: "heavyFn",
        kind: "function",
        effectiveLines: 40,
        maxComplexity: 12,
      },
    ],
  };

  it("passes real max_complexity reduction and ignores forged caller reportedBaseline", () => {
    const candidate: VerificationArchitectureFitnessSnapshot = {
      ...baseSnapshot,
      symbolMetrics: [
        {
          symbolId: sym("sym:v1|src/a/x.ts|function|heavyFn"),
          file: wp("src/a/x.ts"),
          name: "heavyFn",
          kind: "function",
          effectiveLines: 14,
          maxComplexity: 4,
        },
        {
          symbolId: sym("sym:v1|src/a/helper.ts|function|partOne"),
          file: wp("src/a/helper.ts"),
          name: "partOne",
          kind: "function",
          effectiveLines: 15,
          maxComplexity: 5,
        },
        {
          symbolId: sym("sym:v1|src/a/helper.ts|function|partTwo"),
          file: wp("src/a/helper.ts"),
          name: "partTwo",
          kind: "function",
          effectiveLines: 14,
          maxComplexity: 4,
        },
      ],
    };

    const diff = evaluateArchitectureFitnessDiff(baseSnapshot, candidate, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [wp("src/a/x.ts"), wp("src/a/helper.ts")],
      structuralGoal: {
        intent: "extract_function",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "max_complexity",
        reportedBaseline: 99,
      },
    });
    expect(diff.passed).toBe(true);
    expect(diff.structuralGoalEvaluation?.met).toBe(true);
    expect(diff.structuralGoalEvaluation?.goal.baseline).toBe(12);
    expect(diff.structuralGoalEvaluation?.candidateValue).toBe(5);
    expect(diff.warnings.some((w) => w.includes("99"))).toBe(true);
  });

  it("rejects pure file relocation, behavior deletion, and incomparable metrics with STRUCTURAL_GOAL_UNMET", () => {
    // 1) Pure file relocation: identical complexity in new file
    const relocated: VerificationArchitectureFitnessSnapshot = {
      ...baseSnapshot,
      symbolMetrics: [
        {
          symbolId: sym("sym:v1|src/a/moved.ts|function|heavyFn"),
          file: wp("src/a/moved.ts"),
          name: "heavyFn",
          kind: "function",
          effectiveLines: 40,
          maxComplexity: 12,
        },
      ],
    };
    const relocDiff = evaluateArchitectureFitnessDiff(baseSnapshot, relocated, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [wp("src/a/x.ts"), wp("src/a/moved.ts")],
      structuralGoal: {
        intent: "split_module",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "max_complexity",
      },
    });
    expect(relocDiff.passed).toBe(false);
    expect(relocDiff.primaryReasonCode).toBe("STRUCTURAL_GOAL_UNMET");
    expect(relocDiff.structuralGoalEvaluation?.detail).toContain("relocating");

    // 2) Deleting target symbol / emptying behavior
    const deleted: VerificationArchitectureFitnessSnapshot = {
      ...baseSnapshot,
      symbolMetrics: [],
    };
    const delDiff = evaluateArchitectureFitnessDiff(baseSnapshot, deleted, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [wp("src/a/x.ts")],
      structuralGoal: {
        intent: "extract_function",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "max_complexity",
      },
    });
    expect(delDiff.passed).toBe(false);
    expect(delDiff.primaryReasonCode).toBe("STRUCTURAL_GOAL_UNMET");

    // 3) Incomparable (missing symbolMetrics)
    const missingMetrics: VerificationArchitectureFitnessSnapshot = {
      cycleCount: 1,
      cycles: [],
      escapeHatches: [],
      fileComplexity: [],
    };
    const incDiff = evaluateArchitectureFitnessDiff(missingMetrics, missingMetrics, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      structuralGoal: {
        intent: "extract_function",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "max_complexity",
      },
    });
    expect(incDiff.passed).toBe(false);
    expect(incDiff.structuralGoalEvaluation?.comparable).toBe(false);
    expect(incDiff.structuralGoalEvaluation?.incomparabilityReason).toBeDefined();
  });

  it("evaluates cycle_count and cross_boundary_edges structural goals accurately", () => {
    const reduced: VerificationArchitectureFitnessSnapshot = {
      ...baseSnapshot,
      cycleCount: 0,
      cycles: [],
      dependencyEdges: [{ from: wp("src/a/x.ts"), to: wp("src/b/y.ts") }],
    };
    const cycleDiff = evaluateArchitectureFitnessDiff(baseSnapshot, reduced, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      structuralGoal: {
        intent: "split_module",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "cycle_count",
      },
    });
    expect(cycleDiff.passed).toBe(true);
    expect(cycleDiff.structuralGoalEvaluation?.delta).toBe(-1);

    const boundaryDiff = evaluateArchitectureFitnessDiff(baseSnapshot, reduced, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      structuralGoal: {
        intent: "decouple_class",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "cross_boundary_edges",
        affectedModules: [wp("src/a/x.ts")],
      },
    });
    expect(boundaryDiff.passed).toBe(true);
    expect(boundaryDiff.structuralGoalEvaluation?.goal.baseline).toBe(2);
    expect(boundaryDiff.structuralGoalEvaluation?.candidateValue).toBe(1);
  });

  it("blocks shifting complexity into existing helpers, scope-shrinking cheats, and graph behavior deletion", () => {
    // 1) Shifting branches from target into an already-existing helper in a touched file
    const baseWithHelper: VerificationArchitectureFitnessSnapshot = {
      ...baseSnapshot,
      symbolMetrics: [
        ...(baseSnapshot.symbolMetrics ?? []),
        {
          symbolId: sym("sym:v1|src/a/helper.ts|function|existingHelper"),
          file: wp("src/a/helper.ts"),
          name: "existingHelper",
          kind: "function",
          effectiveLines: 10,
          maxComplexity: 2,
        },
      ],
    };
    const shiftedToExisting: VerificationArchitectureFitnessSnapshot = {
      ...baseWithHelper,
      symbolMetrics: [
        {
          symbolId: sym("sym:v1|src/a/x.ts|function|heavyFn"),
          file: wp("src/a/x.ts"),
          name: "heavyFn",
          kind: "function",
          effectiveLines: 12,
          maxComplexity: 2,
        },
        {
          symbolId: sym("sym:v1|src/a/helper.ts|function|existingHelper"),
          file: wp("src/a/helper.ts"),
          name: "existingHelper",
          kind: "function",
          effectiveLines: 38,
          maxComplexity: 12,
        },
      ],
    };
    const shiftDiff = evaluateArchitectureFitnessDiff(baseWithHelper, shiftedToExisting, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [wp("src/a/x.ts"), wp("src/a/helper.ts")],
      structuralGoal: {
        intent: "extract_function",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "max_complexity",
      },
    });
    expect(shiftDiff.passed).toBe(false);
    expect(shiftDiff.primaryReasonCode).toBe("STRUCTURAL_GOAL_UNMET");

    // 2) Measurement scope shrink cheat (untouched baseline file disappears via config exclude)
    const baseWithFileMetrics: VerificationArchitectureFitnessSnapshot = {
      ...baseSnapshot,
      fileComplexity: [
        { file: wp("src/a/x.ts"), effectiveLines: 30, maxFunctionLines: 20, maxFunctionLinesName: "heavyFn", maxFunctionLinesLine: 1, maxCyclomaticComplexity: 12, maxComplexityFunctionName: "heavyFn", maxComplexityFunctionLine: 1 },
        { file: wp("src/b/y.ts"), effectiveLines: 25, maxFunctionLines: 15, maxFunctionLinesName: "peerFn", maxFunctionLinesLine: 1, maxCyclomaticComplexity: 4, maxComplexityFunctionName: "peerFn", maxComplexityFunctionLine: 1 },
      ],
    };
    const scopeShrunkCandidate: VerificationArchitectureFitnessSnapshot = {
      ...baseWithFileMetrics,
      cycleCount: 0,
      cycles: [],
      dependencyEdges: [],
      fileComplexity: [baseWithFileMetrics.fileComplexity[0]!],
    };
    const scopeDiff = evaluateArchitectureFitnessDiff(baseWithFileMetrics, scopeShrunkCandidate, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [wp("tsconfig.json")],
      structuralGoal: {
        intent: "split_module",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "cycle_count",
      },
    });
    expect(scopeDiff.passed).toBe(false);
    expect(scopeDiff.primaryReasonCode).toBe("STRUCTURAL_GOAL_UNMET");
    expect(scopeDiff.structuralGoalEvaluation?.comparable).toBe(false);
    expect(scopeDiff.structuralGoalEvaluation?.incomparabilityReason).toContain("Measurement scope changed");

    // 3) Behavior deletion on cross_boundary_edges (emptying touched file to erase edges)
    const wipedCandidate: VerificationArchitectureFitnessSnapshot = {
      ...baseWithFileMetrics,
      cycleCount: 0,
      cycles: [],
      dependencyEdges: [],
      fileComplexity: [
        { ...baseWithFileMetrics.fileComplexity[0]!, effectiveLines: 2 },
        baseWithFileMetrics.fileComplexity[1]!,
      ],
    };
    const wipedDiff = evaluateArchitectureFitnessDiff(baseWithFileMetrics, wipedCandidate, {
      ...DEFAULT_ARCHITECTURE_FITNESS_POLICY,
      touchedFiles: [wp("src/a/x.ts")],
      structuralGoal: {
        intent: "decouple_class",
        target: sym("sym:v1|src/a/x.ts|function|heavyFn"),
        metric: "cross_boundary_edges",
      },
    });
    expect(wipedDiff.passed).toBe(false);
    expect(wipedDiff.primaryReasonCode).toBe("STRUCTURAL_GOAL_UNMET");
    expect(wipedDiff.structuralGoalEvaluation?.detail).toContain("behavior deletion");
  });
});

describe("Task 13 Part 2: Composite changeset planning guards (33.5)", () => {
  const projectIdRes = formatProjectUnitId({ languageId: TYPESCRIPT_LANGUAGE_ID, rootPath: "." });
  if (!projectIdRes.ok) throw new Error("Failed to construct dummy ProjectUnitId");
  const dummyProject: ProjectUnitDescriptor = {
    projectId: projectIdRes.value,
    language: TYPESCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    displayName: "TypeScript (root)",
    rootPath: ".",
    configFiles: [wp("tsconfig.json")],
    sourceRoots: ["."],
    manifestPath: wp("package.json"),
    graphGranularity: "file",
  };

  it("forbids lock_behavior mixing, detects conflicting same-file writes, merges compatible non-overlapping hunks, and enforces budget", () => {
    const { repoDir } = createTempTsGitRepo({ "src/a.ts": "export const x = 1;\nexport const y = 2;\n" });
    const fpA = computeContentFingerprint("export const x = 1;\nexport const y = 2;\n");

    // 1) Mixing lock_behavior rejected
    const lockRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      request: {
        kind: "compositeChangeset",
        intent: "extract_function",
        steps: [
          {
            stepId: "s1",
            transform: {
              kind: "verifiedPatch",
              mode: "lock_behavior",
              intent: "add_characterization_tests",
              operations: [{ kind: "create", path: "test/new.test.ts", content: "export {};\n" }],
            },
          },
        ],
      },
    });
    expect(lockRes.ok).toBe(false);
    if (!lockRes.ok) expect(lockRes.error.code).toBe("CHANGESET_CONFLICT");

    // 2) Overlapping unordered same-file writes rejected
    const conflictRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      request: {
        kind: "compositeChangeset",
        intent: "refactor",
        steps: [
          {
            stepId: "s1",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "replace_full", path: "src/a.ts", expectedBeforeFingerprint: fpA, content: "export const x = 10;\n" }],
            },
          },
          {
            stepId: "s2",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "replace_full", path: "src/a.ts", expectedBeforeFingerprint: fpA, content: "export const x = 20;\n" }],
            },
          },
        ],
      },
    });
    expect(conflictRes.ok).toBe(false);
    if (!conflictRes.ok) expect(conflictRes.error.code).toBe("CHANGESET_CONFLICT");

    // 3) Compatible non-overlapping same-file edit_hunks merged cleanly
    const mergedRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      request: {
        kind: "compositeChangeset",
        intent: "refactor",
        steps: [
          {
            stepId: "s1",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "edit_hunks", path: "src/a.ts", expectedBeforeFingerprint: fpA, hunks: [{ oldText: "export const x = 1;", newText: "export const x = 10;" }] }],
            },
          },
          {
            stepId: "s2",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "edit_hunks", path: "src/a.ts", expectedBeforeFingerprint: fpA, hunks: [{ oldText: "export const y = 2;", newText: "export const y = 20;" }] }],
            },
          },
        ],
      },
    });
    expect(mergedRes.ok).toBe(true);
    if (mergedRes.ok) {
      expect(mergedRes.value.plan.mergedSameFileCount).toBe(1);
      expect(mergedRes.value.executableSteps.length).toBe(1);
      expect(mergedRes.value.plan.steps[0]?.mergedFromStepIds).toEqual(["s1", "s2"]);
    }

    // 4) Budget exceeded rejected
    const budgetRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      request: {
        kind: "compositeChangeset",
        intent: "refactor",
        maxTotalChangedLines: 2,
        steps: [
          {
            stepId: "s1",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "create", path: "src/big.ts", content: "a\nb\nc\nd\n" }],
            },
          },
        ],
      },
    });
    expect(budgetRes.ok).toBe(false);
    if (!budgetRes.ok) expect(budgetRes.error.code).toBe("CHANGESET_CONFLICT");

    // 5) Cyclic dependsOn, test-file mixing via allowTestFileEdits/isTestFilePath, fingerprint mismatch on merge, maxTotalFiles
    const cyclicRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      request: {
        kind: "compositeChangeset",
        intent: "refactor",
        steps: [
          {
            stepId: "s1",
            dependsOn: ["s2"],
            transform: { kind: "verifiedPatch", mode: "refactor", intent: "split_module", operations: [{ kind: "create", path: "src/b.ts", content: "export const b = 1;\n" }] },
          },
          {
            stepId: "s2",
            dependsOn: ["s1"],
            transform: { kind: "verifiedPatch", mode: "refactor", intent: "split_module", operations: [{ kind: "create", path: "src/c.ts", content: "export const c = 1;\n" }] },
          },
        ],
      },
    });
    expect(cyclicRes.ok).toBe(false);
    if (!cyclicRes.ok) expect(cyclicRes.error.code).toBe("CHANGESET_CONFLICT");

    const testMixRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      isTestFilePath: (p) => p.includes("test/"),
      request: {
        kind: "compositeChangeset",
        intent: "refactor",
        steps: [
          {
            stepId: "s-test",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "create", path: "test/extra.test.ts", content: "export {};\n" }],
            },
          },
        ],
      },
    });
    expect(testMixRes.ok).toBe(false);
    if (!testMixRes.ok) expect(testMixRes.error.code).toBe("CHANGESET_CONFLICT");

    const fpMismatchMergeRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      request: {
        kind: "compositeChangeset",
        intent: "refactor",
        steps: [
          {
            stepId: "s1",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "edit_hunks", path: "src/a.ts", expectedBeforeFingerprint: fpA, hunks: [{ oldText: "export const x = 1;", newText: "export const x = 10;" }] }],
            },
          },
          {
            stepId: "s2",
            transform: {
              kind: "verifiedPatch",
              mode: "refactor",
              intent: "split_module",
              operations: [{ kind: "edit_hunks", path: "src/a.ts", expectedBeforeFingerprint: "0".repeat(64), hunks: [{ oldText: "export const y = 2;", newText: "export const y = 20;" }] }],
            },
          },
        ],
      },
    });
    expect(fpMismatchMergeRes.ok).toBe(false);
    if (!fpMismatchMergeRes.ok) expect(fpMismatchMergeRes.error.code).toBe("CHANGESET_CONFLICT");

    const maxFilesRes = planCompositeChangeset({
      workspaceRoot: repoDir,
      projectUnit: dummyProject,
      request: {
        kind: "compositeChangeset",
        intent: "refactor",
        maxTotalFiles: 1,
        steps: [
          {
            stepId: "s1",
            transform: { kind: "verifiedPatch", mode: "refactor", intent: "split_module", operations: [{ kind: "create", path: "src/f1.ts", content: "export const a = 1;\n" }] },
          },
          {
            stepId: "s2",
            transform: { kind: "verifiedPatch", mode: "refactor", intent: "split_module", operations: [{ kind: "create", path: "src/f2.ts", content: "export const b = 2;\n" }] },
          },
        ],
      },
    });
    expect(maxFilesRes.ok).toBe(false);
    if (!maxFilesRes.ok) expect(maxFilesRes.error.code).toBe("CHANGESET_CONFLICT");
  });
});

describe("Task 13 Part 3: Real Git E2E rollback, cancellation, drift & single-vs-composite comparison", () => {
  it("blocks cross-project step, state drift, and aborted signal before creating any commit", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo({
      "src/index.ts": "export { calculateOrderTotal } from './pricing.js';\nexport type { OrderInput } from './pricingTypes.js';\n",
      "src/pricingTypes.ts": PRICING_TYPES_SOURCE,
      "src/pricing.ts": COMPLEX_PRICING_SOURCE,
      "pyapp/pyproject.toml": "[project]\nname = 'pyapp'\nversion = '0.1.0'\n",
      "pyapp/main.py": "def run():\n    return 1\n",
    });
    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const beforeAll = snapshotRepo(repoDir);
    try {
      const abortCtrl = new AbortController();
      abortCtrl.abort();
      const cancelled = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        projectId: "typescript:.",
        executionAuthorization: EXEC_AUTH,
        signal: abortCtrl.signal,
        transform: {
          kind: "compositeChangeset",
          intent: "extract_function",
          steps: [
            {
              stepId: "create-helpers",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
          ],
        },
      });
      expect(["blocked", "rolled_back"]).toContain(cancelled.status);

      const crossProj = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        projectId: "typescript:.",
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          steps: [
            {
              stepId: "touch-ts",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
            {
              stepId: "touch-py",
              dependsOn: ["touch-ts"],
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "pyapp/extra.py", content: "x = 1\n" }],
              },
            },
          ],
        },
      });
      expect(crossProj.status).toBe("blocked");
      if (crossProj.status === "blocked") {
        expect(crossProj.reason.code).toBe("CROSS_PROJECT_PATCH_BLOCKED");
      }

      const dryRunRes = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        projectId: "typescript:.",
        dryRun: true,
        transform: {
          kind: "compositeChangeset",
          intent: "extract_function",
          steps: [
            {
              stepId: "create-helpers",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
          ],
        },
      });
      expect(dryRunRes.status).toBe("dry_run_ready");
      expect(formatSafeRefactorOutcomeText(dryRunRes)).toContain("Plan: compositeChangeset (extract_function");

      const drifted = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        projectId: "typescript:.",
        expectedRevision: "0000000000000000000000000000000000000000",
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "extract_function",
          steps: [
            {
              stepId: "create-helpers",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
          ],
        },
      });
      expect(drifted.status).toBe("blocked");
      if (drifted.status === "blocked") expect(drifted.reason.code).toBe("REVISION_MISMATCH");

      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeAll);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  });

  it("rolls back cleanly with 0 orphan worktrees when AbortSignal fires mid-execution between step 1 and step 2", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo({
      "src/index.ts": "export { calculateOrderTotal } from './pricing.js';\nexport type { OrderInput } from './pricingTypes.js';\n",
      "src/pricingTypes.ts": PRICING_TYPES_SOURCE,
      "src/pricing.ts": COMPLEX_PRICING_SOURCE,
    });
    const pricingFp = computeContentFingerprint(COMPLEX_PRICING_SOURCE);
    const beforeAll = snapshotRepo(repoDir);
    const managedRegistry = buildManagedLanguageRegistry();
    const { evidenceStore, repoWriteLock, analysisSnapshotCache } = createStorageBackends({ storageMode: "memory" });
    const sandboxManager = createSandboxManager({ managedTempRoot, repoWriteLock });
    const ports = createWorkflowPorts({
      registry: managedRegistry.registry,
      sandboxManager,
      evidenceStore,
      analysisSnapshotCache,
    });
    const abortCtrl = new AbortController();
    let appliedSteps = 0;
    const origApply = ports.safeRefactorPorts.applyVerifiedPatch!;
    const wrappedPorts = {
      ...ports.safeRefactorPorts,
      applyVerifiedPatch: async (...args: Parameters<typeof origApply>) => {
        const res = await origApply(...args);
        appliedSteps += 1;
        abortCtrl.abort();
        return res;
      },
    };
    try {
      const outcome = await executeSafeRefactorStep(wrappedPorts, {
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        signal: abortCtrl.signal,
        transform: {
          kind: "compositeChangeset",
          intent: "extract_function",
          steps: [
            {
              stepId: "create-helpers",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
            {
              stepId: "simplify-pricing",
              dependsOn: ["create-helpers"],
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "replace_full", path: "src/pricing.ts", expectedBeforeFingerprint: pricingFp, content: SIMPLIFIED_PRICING_SOURCE }],
              },
            },
          ],
        },
      });
      expect(appliedSteps).toBe(1);
      expect(outcome.status).toBe("rolled_back");
      if (outcome.status === "rolled_back") {
        expect(outcome.reason.code).toBe("REQUEST_CANCELLED");
      }
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeAll);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await managedRegistry.dispose();
    }
  });

  it("rolls back cleanly with 0 commits on step-N syntax failure and on final-gate STRUCTURAL_GOAL_UNMET pure relocation", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo({
      "src/index.ts": "export { calculateOrderTotal } from './pricing.js';\nexport type { OrderInput } from './pricingTypes.js';\n",
      "src/pricingTypes.ts": PRICING_TYPES_SOURCE,
      "src/pricing.ts": COMPLEX_PRICING_SOURCE,
    });
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const pricingFp = computeContentFingerprint(COMPLEX_PRICING_SOURCE);
    const beforeAll = snapshotRepo(repoDir);
    try {
      const stepNFail = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "extract_function",
          steps: [
            {
              stepId: "create-helpers",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
            {
              stepId: "broken-syntax",
              dependsOn: ["create-helpers"],
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "replace_full", path: "src/pricing.ts", expectedBeforeFingerprint: pricingFp, content: "export function broken( { {\n" }],
              },
            },
          ],
        },
      });
      expect(stepNFail.status).toBe("rolled_back");
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeAll);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);

      const fakeReloc = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "split_module",
          structuralGoal: {
            intent: "split_module",
            target: sym("sym:v1|src/pricing.ts|function|calculateOrderTotal"),
            metric: "max_complexity",
          },
          steps: [
            {
              stepId: "move-only",
              transform: {
                kind: "moveSymbol",
                symbolId: "sym:v1|src/pricing.ts|function|calculateOrderTotal",
                targetFile: "src/pricingMoved.ts",
                preserveReExport: true,
              },
            },
          ],
        },
      });
      expect(fakeReloc.status).toBe("rolled_back");
      if (fakeReloc.status === "rolled_back") {
        const fitnessGate = fakeReloc.gateReport?.gates.find((g) => g.gateId === "architecture_fitness");
        expect(fitnessGate?.status).toBe("failed");
        expect(fitnessGate?.reasonCode).toBe("STRUCTURAL_GOAL_UNMET");
      }
      expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(initialSha);
      expect(snapshotRepo(repoDir)).toEqual(beforeAll);
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("commits multi-step composite changeset atomically in 1 worktree with real StructuralGoal reduction", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo({
      "src/index.ts": "export { calculateOrderTotal } from './pricing.js';\nexport type { OrderInput } from './pricingTypes.js';\n",
      "src/pricingTypes.ts": PRICING_TYPES_SOURCE,
      "src/pricing.ts": COMPLEX_PRICING_SOURCE,
    });
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const pricingFp = computeContentFingerprint(COMPLEX_PRICING_SOURCE);
    try {
      const committed = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "extract_function",
          structuralGoal: {
            intent: "extract_function",
            target: sym("sym:v1|src/pricing.ts|function|calculateOrderTotal"),
            metric: "max_complexity",
            extractedSymbols: [
              sym("sym:v1|src/pricingHelpers.ts|function|computeDiscountRate"),
              sym("sym:v1|src/pricingHelpers.ts|function|resolveTaxRate"),
            ],
          },
          steps: [
            {
              stepId: "create-helpers",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
            {
              stepId: "simplify-pricing",
              dependsOn: ["create-helpers"],
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [
                  {
                    kind: "replace_full",
                    path: "src/pricing.ts",
                    expectedBeforeFingerprint: pricingFp,
                    content: SIMPLIFIED_PRICING_SOURCE,
                  },
                ],
              },
            },
          ],
        },
      });
      expect(committed.status).toBe("committed");
      if (committed.status === "committed") {
        expect(committed.gateReport.decision).toBe("safe_to_commit");
        const fitnessGate = committed.gateReport.gates.find((g) => g.gateId === "architecture_fitness");
        expect(fitnessGate?.status).toBe("passed");
        if (fitnessGate?.details.kind === "architecture_fitness") {
          expect(fitnessGate.details.structuralGoalEvaluation?.met).toBe(true);
          expect((fitnessGate.details.structuralGoalEvaluation?.delta ?? 0) < 0).toBe(true);
        }
        expect(git(repoDir, ["rev-list", "--count", `${initialSha}..HEAD`])).toBe("1");
      }
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("merges compatible non-overlapping same-file edit_hunks and commits atomically in 1 worktree", async () => {
    const { repoDir, managedTempRoot, initialSha } = createTempTsGitRepo({
      "src/index.ts": "export { computeDiscountRate, resolveTaxRate } from './pricingHelpers.js';\nexport type { OrderInput } from './pricingTypes.js';\n",
      "src/pricingTypes.ts": PRICING_TYPES_SOURCE,
      "src/pricingHelpers.ts": EXTRACTED_PRICING_HELPERS,
    });
    const app = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot } });
    const helpersFp = computeContentFingerprint(EXTRACTED_PRICING_HELPERS);
    try {
      const mergedCommit = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "refactor",
          steps: [
            {
              stepId: "tweak-eu",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "general_refactor",
                operations: [{ kind: "edit_hunks", path: "src/pricingHelpers.ts", expectedBeforeFingerprint: helpersFp, hunks: [{ oldText: "if (country === 'EU') return 0.2;", newText: "if (country === 'EU') return 0.20;" }] }],
              },
            },
            {
              stepId: "tweak-jp",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "general_refactor",
                operations: [{ kind: "edit_hunks", path: "src/pricingHelpers.ts", expectedBeforeFingerprint: helpersFp, hunks: [{ oldText: "if (country === 'JP') return 0.1;", newText: "if (country === 'JP') return 0.10;" }] }],
              },
            },
          ],
        },
      });
      expect(mergedCommit.status).toBe("committed");
      if (mergedCommit.status === "committed" && mergedCommit.plan.operation === "compositeChangeset") {
        expect(mergedCommit.plan.mergedSameFileCount).toBe(1);
        expect(mergedCommit.plan.steps).toHaveLength(1);
      }
      expect(git(repoDir, ["rev-list", "--count", `${initialSha}..HEAD`])).toBe("1");
      assertNoOrphanWorktrees(repoDir, managedTempRoot);
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("compares single-step sequential vs composite execution on identical task (worktrees, gate runs, duration, outcome; external tokens NOT MEASURED)", async () => {
    const initialFiles = {
      "src/index.ts": "export { calculateOrderTotal } from './pricing.js';\nexport type { OrderInput } from './pricingTypes.js';\n",
      "src/pricingTypes.ts": PRICING_TYPES_SOURCE,
      "src/pricing.ts": COMPLEX_PRICING_SOURCE,
    };
    const pricingFp = computeContentFingerprint(COMPLEX_PRICING_SOURCE);

    const repoA = createTempTsGitRepo(initialFiles);
    const repoB = createTempTsGitRepo(initialFiles);
    const appA = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot: repoA.managedTempRoot } });
    const appB = createApplication({ storageMode: "memory", sandboxOptions: { managedTempRoot: repoB.managedTempRoot } });
    try {
      const startA = Date.now();
      const resA1 = await appA.executeSafeRefactorStep({
        targetPath: repoA.repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "split_module",
          operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
        },
      });
      const resA2 = await appA.executeSafeRefactorStep({
        targetPath: repoA.repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "split_module",
          operations: [
            { kind: "replace_full", path: "src/pricing.ts", expectedBeforeFingerprint: pricingFp, content: SIMPLIFIED_PRICING_SOURCE },
          ],
        },
      });
      const durationSingleMs = Date.now() - startA;

      const startB = Date.now();
      const resB = await appB.executeSafeRefactorStep({
        targetPath: repoB.repoDir,
        executionAuthorization: EXEC_AUTH,
        transform: {
          kind: "compositeChangeset",
          intent: "extract_function",
          steps: [
            {
              stepId: "step-1",
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [{ kind: "create", path: "src/pricingHelpers.ts", content: EXTRACTED_PRICING_HELPERS }],
              },
            },
            {
              stepId: "step-2",
              dependsOn: ["step-1"],
              transform: {
                kind: "verifiedPatch",
                mode: "refactor",
                intent: "split_module",
                operations: [
                  { kind: "replace_full", path: "src/pricing.ts", expectedBeforeFingerprint: pricingFp, content: SIMPLIFIED_PRICING_SOURCE },
                ],
              },
            },
          ],
        },
      });
      const durationCompositeMs = Date.now() - startB;

      expect(resA1.status).toBe("committed");
      expect(resA2.status).toBe("committed");
      expect(resB.status).toBe("committed");
      if (resA1.status === "committed" && resA2.status === "committed" && resB.status === "committed") {
        // 1) Worktree transaction count: 2 sequential worktree transactions vs 1 atomic worktree transaction
        const evA1 = await appA.getEvidence({ evidenceId: resA1.evidenceId });
        const evA2 = await appA.getEvidence({ evidenceId: resA2.evidenceId });
        const evB = await appB.getEvidence({ evidenceId: resB.evidenceId });
        expect(evA1.ok && evA2.ok && evB.ok).toBe(true);
        if (evA1.ok && evA2.ok && evB.ok) {
          expect(evA1.value.evidenceId).not.toBe(evA2.value.evidenceId);
          expect(evA1.value.mergedCommitSha).toBe(evA2.value.baseSha);
          expect(evB.value.operation).toBe("compositeChangeset");
          expect(evB.value.mergedCommitSha).toBeTruthy();
        }
        const listA = await appA.listEvidenceSummaries();
        const listB = await appB.listEvidenceSummaries();
        expect(listA.ok && listA.value.items.length === 2).toBe(true);
        expect(listB.ok && listB.value.items.length === 1).toBe(true);

        // 2) Gate execution count & identical non-skipped gate set (no verification shortcut)
        const executedIds = (gates: readonly { readonly gateId: string; readonly status: string }[]) =>
          gates.filter((g) => g.status !== "skipped").map((g) => g.gateId).sort();
        const singleGateRuns = executedIds(resA1.gateReport.gates).length + executedIds(resA2.gateReport.gates).length;
        const compositeGateRuns = executedIds(resB.gateReport.gates).length;
        expect(compositeGateRuns).toBeGreaterThanOrEqual(4);
        expect(singleGateRuns).toBe(compositeGateRuns * 2);
        expect(executedIds(resB.gateReport.gates)).toEqual(executedIds(resA2.gateReport.gates));
      }
      // 3) Commit count, duration, full repo byte-for-byte equivalence, and 0 orphan worktrees
      expect(Number(git(repoA.repoDir, ["rev-list", "--count", `${repoA.initialSha}..HEAD`]))).toBe(2);
      expect(Number(git(repoB.repoDir, ["rev-list", "--count", `${repoB.initialSha}..HEAD`]))).toBe(1);
      expect(durationSingleMs).toBeGreaterThan(0);
      expect(durationCompositeMs).toBeGreaterThan(0);
      expect(snapshotRepo(repoB.repoDir)).toEqual(snapshotRepo(repoA.repoDir));
      assertNoOrphanWorktrees(repoA.repoDir, repoA.managedTempRoot);
      assertNoOrphanWorktrees(repoB.repoDir, repoB.managedTempRoot);
    } finally {
      await appA.dispose();
      await appB.dispose();
    }
  }, 60_000);
});

it.each([1, 12, 13])("R4.3 charges both additions and removals with a %i-line budget", async (limit) => {
  const source = Array.from({length:12}, (_,i) => "const value" + String(i) + " = 1;").join("\n");
  const {repoDir,managedTempRoot,initialSha} = createTempTsGitRepo({
    "src/index.ts":"export const version = 1;", "src/detail.ts":source,
  });
  const app = createApplication({storageMode:"memory",sandboxOptions:{managedTempRoot}});
  try {
    const result = await app.executeSafeRefactorStep({
      targetPath:repoDir,executionAuthorization:EXEC_AUTH,
      transform:{kind:"compositeChangeset",intent:"refactor",maxTotalChangedLines:limit,
        steps:[{stepId:"replace",transform:{kind:"verifiedPatch",mode:"refactor",intent:"general_refactor",
          operations:[{kind:"replace_full",path:"src/detail.ts",expectedBeforeFingerprint:computeContentFingerprint(source),
            content:"const replacement = 2;"}]}}]},
    });
    if (limit === 13) {
      expect(result.status).toBe("committed");
    } else {
      expect(result).toMatchObject({status:"rolled_back",reason:{code:"CHANGESET_ACTUAL_BUDGET_EXCEEDED"}});
      expect(git(repoDir,["rev-parse","HEAD"])).toBe(initialSha);
      expect(fs.readFileSync(path.join(repoDir,"src/detail.ts"),"utf8")).toBe(source);
    }
    expect(git(repoDir,["status","--porcelain"])).toBe("");
    expect(git(repoDir,["worktree","list","--porcelain"]).match(/^worktree /gm)).toHaveLength(1);
  } finally { await app.dispose(); }
}, 60_000);
