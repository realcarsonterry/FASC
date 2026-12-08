import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import type {
  ArchitectureFitnessSnapshot,
  DependencyGraphReport,
  TypeDiagnosticsReport,
  UnknownScanReport,
} from "../../../src/modules/analysis/public.js";
import type { WorkspaceDescriptor } from "../../../src/modules/workspace/public.js";
import {
  ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION,
  DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES,
  computeAnalysisCacheKeyHash,
  createFileAnalysisSnapshotCache,
  deriveCacheRepoHash,
  resolveRepoCacheDir,
} from "../../../src/platform/storage/index.js";
import type { AnalysisSnapshotCacheKey } from "../../../src/platform/storage/index.js";
import type { LanguageId, ProjectRootPath, ProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import type { WorkspacePath } from "../../../src/shared/workspacePath.js";
import { runAnalyzeWorkspace } from "../../../src/workflows/analyze-workspace/index.js";
import { runPlanRefactor } from "../../../src/workflows/plan-refactor/index.js";
import {
  buildProjectSnapshotCacheKey,
  isValidCachedProjectAnalysisSnapshot,
} from "../../../src/workflows/shared/analysisSnapshotCachePort.js";
import type {
  AnalysisSnapshotCachePort,
  CachedProjectAnalysisSnapshot,
} from "../../../src/workflows/shared/analysisSnapshotCachePort.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeKey(overrides?: Partial<AnalysisSnapshotCacheKey>): AnalysisSnapshotCacheKey {
  return {
    workspaceId: "ws_1234567890abcdef",
    projectId: "typescript:.",
    revisionFingerprint: "git:aaaa1111bbbb2222",
    analyzerVersion: "2.1.0",
    configFingerprintHash: "cfg_0000111122223333",
    ...overrides,
  };
}

function makeFakeProjectUnit(): ProjectUnitDescriptor {
  return {
    projectId: "typescript:." as ProjectUnitId,
    language: "typescript" as LanguageId,
    ecosystem: "node",
    displayName: "root",
    rootPath: "." as ProjectRootPath,
    configFiles: ["tsconfig.json" as WorkspacePath],
    sourceRoots: ["src" as ProjectRootPath],
    manifestPath: "package.json" as WorkspacePath,
    graphGranularity: "file",
  };
}

function makeFakeWorkspace(dirty: boolean): WorkspaceDescriptor {
  return {
    workspaceId: "ws_abcdef0123456789",
    name: "demo-repo",
    projects: [makeFakeProjectUnit()],
    unmanagedPaths: [],
    tsconfigPath: "tsconfig.json" as WorkspacePath,
    revision: {
      kind: "git",
      value: "deadbeef1234567890",
      dirty,
      gitScope: "repo-root",
    },
    submodulePaths: [],
  };
}

function makeFakeGraph(): DependencyGraphReport {
  return {
    graphGranularity: "file",
    hotspotFormula: "formula",
    summary: {
      fileCount: 1,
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
        path: "src/app.ts" as WorkspacePath,
        fanIn: 0,
        fanOut: 0,
        runtimeFanIn: 0,
        runtimeFanOut: 0,
        effectiveLines: 20,
        inCycle: false,
        hotspotScore: 2,
      },
    ],
    hotspots: [],
  };
}

function makeFakeUnknowns(): UnknownScanReport {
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

function makeFakeFitness(): ArchitectureFitnessSnapshot {
  return {
    cycleCount: 0,
    cycles: [],
    escapeHatches: [],
    fileComplexity: [],
  };
}

function makeFakeDiagnostics(errorCount: number): TypeDiagnosticsReport {
  return {
    languageId: "typescript" as LanguageId,
    projectId: "typescript:." as ProjectUnitId,
    analyzer: { name: "typescript", version: "6.0.0" },
    summary: {
      total: errorCount,
      errorCount,
      warningCount: 0,
      suggestionCount: 0,
      messageCount: 0,
    },
    diagnostics:
      errorCount > 0
        ? [
            {
              code: 2322,
              category: "error",
              message: "Type 'string' is not assignable to type 'number'.",
              file: "src/app.ts" as WorkspacePath,
              position: { line: 4, column: 3 },
            },
          ]
        : [],
  };
}

describe("analysisSnapshotCache (persistent OS state root cache)", () => {
  it("hits cache on matching 5-tuple, misses on version/config/revision changes, and isolates under <stateRoot>/cache/<repoHash>/", async () => {
    const stateRoot = createTempDir("fasc-cache-state-");
    const repoDir = createTempDir("fasc-cache-target-");
    const cache = createFileAnalysisSnapshotCache<{ readonly value: number }>({ stateRoot });
    expect(DEFAULT_ANALYSIS_CACHE_MAX_ENTRIES).toBe(64);

    const key = makeKey();
    expect(await cache.get(key)).toBeNull();
    await cache.set(key, { value: 42 });

    expect(await cache.get(key)).toEqual({ value: 42 });
    // Natural invalidation on any 5-tuple change
    expect(await cache.get(makeKey({ analyzerVersion: "2.2.0" }))).toBeNull();
    expect(await cache.get(makeKey({ configFingerprintHash: "cfg_changed" }))).toBeNull();
    expect(await cache.get(makeKey({ revisionFingerprint: "git:ffff9999" }))).toBeNull();
    expect(await cache.get(makeKey({ projectId: "python:backend" }))).toBeNull();

    // Verify stored under <stateRoot>/cache/<repoHash>/ and zero files written to target repo
    const repoCacheDir = resolveRepoCacheDir(stateRoot, deriveCacheRepoHash(key.workspaceId));
    const expectedFile = path.join(repoCacheDir, `${computeAnalysisCacheKeyHash(key)}.json`);
    expect(fs.existsSync(expectedFile)).toBe(true);
    expect(fs.readdirSync(repoDir)).toEqual([]);
  });

  it("bypasses cache on dirty git worktree and computes key on clean git/content-hash revision", () => {
    const unit = makeFakeProjectUnit();
    const dirtyWs = makeFakeWorkspace(true);
    const cleanWs = makeFakeWorkspace(false);

    expect(buildProjectSnapshotCacheKey(dirtyWs, unit)).toBeNull();
    const cleanKey = buildProjectSnapshotCacheKey(cleanWs, unit);
    expect(cleanKey).not.toBeNull();
    expect(cleanKey?.revisionFingerprint).toBe("git:deadbeef1234567890");
    expect(cleanKey?.workspaceId).toBe(cleanWs.workspaceId);
    expect(cleanKey?.projectId).toBe(unit.projectId);
  });

  it("self-heals corrupt JSON and unknown schemaVersion files by failing closed and deleting them", async () => {
    const stateRoot = createTempDir("fasc-cache-corrupt-");
    const cache = createFileAnalysisSnapshotCache<{ readonly ok: boolean }>({ stateRoot });
    const key = makeKey();
    const repoCacheDir = resolveRepoCacheDir(stateRoot, deriveCacheRepoHash(key.workspaceId));
    fs.mkdirSync(repoCacheDir, { recursive: true });
    const filePath = path.join(repoCacheDir, `${computeAnalysisCacheKeyHash(key)}.json`);

    // 1. Corrupt JSON
    fs.writeFileSync(filePath, "{broken-json", "utf8");
    expect(await cache.get(key)).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);

    // 2. Unknown schema version
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        schemaVersion: "99.0",
        savedAtMs: Date.now(),
        key,
        value: { ok: true },
      }),
      "utf8",
    );
    expect(await cache.get(key)).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);

    // 3. Rebuilds cleanly after self-heal
    await cache.set(key, { ok: true });
    expect(await cache.get(key)).toEqual({ ok: true });
    const envelope = JSON.parse(fs.readFileSync(filePath, "utf8")) as { schemaVersion: string };
    expect(envelope.schemaVersion).toBe(ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION);
  });

  it("enforces deterministic bounded eviction and immediate repo invalidation", async () => {
    const stateRoot = createTempDir("fasc-cache-evict-");
    let tick = 1_000;
    const cache = createFileAnalysisSnapshotCache<{ readonly seq: number }>({
      stateRoot,
      maxEntries: 3,
      nowMs: () => {
        tick += 100;
        return tick;
      },
    });

    const keys = [1, 2, 3, 4].map((n) => makeKey({ revisionFingerprint: `git:rev${n}` }));
    for (let i = 0; i < keys.length; i += 1) {
      await cache.set(keys[i]!, { seq: i + 1 });
    }

    // Entry 1 (oldest) must be evicted; entries 2, 3, 4 remain
    expect(await cache.get(keys[0]!)).toBeNull();
    expect(await cache.get(keys[1]!)).toEqual({ seq: 2 });
    expect(await cache.get(keys[2]!)).toEqual({ seq: 3 });
    expect(await cache.get(keys[3]!)).toEqual({ seq: 4 });

    // Invalidation clears all entries for the repo
    const removed = await cache.invalidateRepo(keys[0]!.workspaceId);
    expect(removed).toBe(3);
    expect(await cache.get(keys[3]!)).toBeNull();
  });

  it("preserves TS builtinDiagnostics when analyze runs before plan and hits cache on subsequent plan", async () => {
    const stateRoot = createTempDir("fasc-cache-plan-diag-");
    const fileCache = createFileAnalysisSnapshotCache<CachedProjectAnalysisSnapshot>({
      stateRoot,
      validate: isValidCachedProjectAnalysisSnapshot,
    });
    const cachePort: AnalysisSnapshotCachePort = {
      get: (k) => fileCache.get(k),
      set: (k, v) => fileCache.set(k, v),
      invalidateWorkspace: (wsId) => fileCache.invalidateRepo(wsId),
    };

    const workspace = makeFakeWorkspace(false);
    let sessionOpens = 0;
    let diagCalls = 0;

    const commonPorts = {
      inspectWorkspace: async () =>
        ok({ descriptor: workspace, status: "healthy" as const, checks: [] }),
      openAnalysisSession: async () => {
        sessionOpens += 1;
        return ok({
          supportsBuiltinTypeDiagnostics: true,
          analyzeDependencyGraph: async () => ok(makeFakeGraph()),
          scanUnknowns: async () => ok(makeFakeUnknowns()),
          captureArchitectureFitness: async () => ok(makeFakeFitness()),
          discoverRelatedTests: async () => ok({}),
          collectTypeDiagnostics: async () => {
            diagCalls += 1;
            return ok(makeFakeDiagnostics(1));
          },
          dispose: async () => undefined,
        });
      },
      analysisSnapshotCache: cachePort,
    };

    // 1. Run analyze -> saves snapshot with builtinDiagnostics === undefined
    const a1 = await runAnalyzeWorkspace(commonPorts, { targetPath: "/virtual/repo" });
    expect(a1.ok).toBe(true);
    expect(sessionOpens).toBe(1);
    expect(diagCalls).toBe(0);

    // 2. Second analyze hits cache (0 new sessions)
    const a2 = await runAnalyzeWorkspace(commonPorts, { targetPath: "/virtual/repo" });
    expect(a2.ok).toBe(true);
    expect(sessionOpens).toBe(1);

    // 3. Run plan -> MUST NOT silently drop builtinDiagnostics; opens session to collect TS diagnostics & writes back
    const p1 = await runPlanRefactor(commonPorts, { targetPath: "/virtual/repo" });
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;
    expect(sessionOpens).toBe(2);
    expect(diagCalls).toBe(1);
    expect(p1.value.diagnostics.summary.errorCount).toBe(1);

    // 4. Second plan -> hits complete cache (0 new sessions, still has 1 diagnostic error!)
    const p2 = await runPlanRefactor(commonPorts, { targetPath: "/virtual/repo" });
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;
    expect(sessionOpens).toBe(2);
    expect(diagCalls).toBe(1);
    expect(p2.value.diagnostics.summary.errorCount).toBe(1);
  });
});
