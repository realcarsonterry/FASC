import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import type { Application } from "../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import type { PatchFileOperationInput } from "../../src/modules/patching/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../src/modules/verification/public.js";
import type { VerificationPolicy } from "../../src/modules/verification/public.js";
import { ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION } from "../../src/platform/storage/index.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import { err } from "../../src/shared/result.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../src/shared/workspacePath.js";
import { EVIDENCE_SCHEMA_VERSION } from "../../src/workflows/evidence/index.js";
import { ANALYSIS_SNAPSHOT_ANALYZER_VERSION } from "../../src/workflows/shared/analysisSnapshotCachePort.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const FIXTURE_DIR = "fixtures/regression/ts-deep-export-delete/project";

/* ------------------------------------------------------------------ */
/* Frozen v2.2 JSON key sets (schemaVersion 1.0)                        */
/* ------------------------------------------------------------------ */

const ANALYZE_REPORT_REQUIRED = [
  "dependencyGraph",
  "health",
  "limitations",
  "schemaVersion",
  "unknowns",
  "workspace",
];
const ANALYZE_REPORT_ALLOWED = [
  ...ANALYZE_REPORT_REQUIRED,
  "byProject",
  "contractSummary",
  "projectScope",
  "workspaceSummary",
];

const VERIFY_REPORT_REQUIRED = ["health", "schemaVersion", "verification", "workspace"];

const HEALTH_REQUIRED = ["checks", "status"];
const WORKSPACE_DESCRIPTOR_REQUIRED = [
  "name",
  "projects",
  "revision",
  "submodulePaths",
  "tsconfigPath",
  "unmanagedPaths",
  "workspaceId",
];
const WORKSPACE_DESCRIPTOR_ALLOWED = [...WORKSPACE_DESCRIPTOR_REQUIRED, "stackInventory"];

const DEPENDENCY_GRAPH_REQUIRED = [
  "cycles",
  "edges",
  "files",
  "graphGranularity",
  "hotspotFormula",
  "hotspots",
  "summary",
];
const DEPENDENCY_EDGE_REQUIRED = ["from", "kind", "to"];
const DEPENDENCY_GRAPH_SUMMARY_REQUIRED = [
  "cycleCount",
  "edgeCount",
  "fileCount",
  "filesInCyclesCount",
  "runtimeEdgeCount",
  "typeOnlyEdgeCount",
];
const FILE_METRICS_REQUIRED = [
  "effectiveLines",
  "fanIn",
  "fanOut",
  "hotspotScore",
  "inCycle",
  "path",
  "runtimeFanIn",
  "runtimeFanOut",
];

const UNKNOWN_SCAN_REQUIRED = ["items", "limitations", "summary"];
const UNKNOWN_SUMMARY_REQUIRED = ["byCategory", "bySeverity", "total"];

const VERIFICATION_REPORT_REQUIRED = [
  "actionableFeedback",
  "decision",
  "decisionReason",
  "gates",
  "limitations",
  "policy",
  "policyDisclosure",
  "schemaVersion",
  "summary",
];
const VERIFICATION_GATE_REQUIRED = [
  "details",
  "durationMs",
  "gateId",
  "reasonCode",
  "status",
  "summary",
  "warnings",
];
const VERIFICATION_SUMMARY_REQUIRED = [
  "failed",
  "inconclusive",
  "needsApproval",
  "passed",
  "skipped",
  "totalGates",
];
const VERIFICATION_POLICY_REQUIRED = [
  "architectureFitness",
  "externalChecks",
  "failFast",
  "gates",
  "projectTests",
  "publicApi",
  "typecheck",
];

const SAFE_REFACTOR_BASE_REQUIRED = [
  "approvals",
  "cleanupDiagnostics",
  "evidenceId",
  "limitations",
  "schemaVersion",
  "workspace",
];
const SAFE_REFACTOR_ALLOWED = [
  ...SAFE_REFACTOR_BASE_REQUIRED,
  "baseSha",
  "gateReport",
  "manualRecovery",
  "mergedCommitSha",
  "plan",
  "reason",
  "receipt",
  "status",
  "transactionState",
];

const VERIFIED_PATCH_PLAN_REQUIRED = [
  "blastRadiusSummary",
  "effectivePolicy",
  "expectedFileFingerprints",
  "intent",
  "limitations",
  "mode",
  "operation",
  "operations",
  "planFingerprint",
  "schemaVersion",
  "touchedFiles",
];
const VERIFIED_PATCH_PLAN_ALLOWED = [
  ...VERIFIED_PATCH_PLAN_REQUIRED,
  "projectId",
  "projectRootPath",
  "tsconfigPath",
];

const EVIDENCE_RECORD_REQUIRED = [
  "approvalsEvaluated",
  "baseRevision",
  "baseSha",
  "cleanupDiagnostics",
  "createdAt",
  "dryRun",
  "error",
  "evidenceId",
  "gateReport",
  "limitations",
  "manualRecovery",
  "mergedCommitSha",
  "operation",
  "outcome",
  "planFingerprint",
  "schemaVersion",
  "target",
  "transactionState",
  "transformReceipt",
  "workspaceId",
  "workspaceName",
];
const EVIDENCE_SUMMARY_ITEM_REQUIRED = [
  "baseSha",
  "cleanupDiagnosticCount",
  "createdAt",
  "dryRun",
  "errorCode",
  "evidenceId",
  "gateDecision",
  "mergedCommitSha",
  "operation",
  "outcome",
  "planFingerprint",
  "schemaVersion",
  "sourceFile",
  "symbolId",
  "targetFile",
  "transactionState",
  "workspaceId",
];
const EVIDENCE_SUMMARY_PAGE_REQUIRED = ["items", "limit", "offset", "total"];

const CACHE_ENVELOPE_REQUIRED = ["key", "savedAtMs", "schemaVersion", "value"];
const CACHE_KEY_REQUIRED = [
  "analyzerVersion",
  "configFingerprintHash",
  "projectId",
  "revisionFingerprint",
  "workspaceId",
];
const CACHED_SNAPSHOT_REQUIRED = ["dependencyGraph", "unknowns"];
const CACHED_SNAPSHOT_ALLOWED = [
  ...CACHED_SNAPSHOT_REQUIRED,
  "architectureFitness",
  "builtinDiagnostics",
  "rawFacts",
  "relatedTestsByFile",
];

const COLD_HOT_BASELINE_PATH = path.join(THIS_DIR, "baseline", "cold-hot-initial.json");
const COLD_HOT_TOP_LEVEL_REQUIRED = [
  "baselineCommit",
  "entryPoint",
  "fixture",
  "measurement",
  "notes",
  "parameters",
  "samples",
  "schemaVersion",
  "summary",
  "tier",
];
const COLD_HOT_SUMMARY_REQUIRED = [
  "coldHotOutputIdentical",
  "coldMedianMs",
  "hotMedianMs",
  "speedupRatio",
];

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectFrozenKeys(
  value: unknown,
  required: readonly string[],
  allowed: readonly string[],
  label: string,
): void {
  expect(isRecord(value), `${label} must be a plain object`).toBe(true);
  const actual = Object.keys(value as Record<string, unknown>).sort();
  const missing = required.filter((key) => !actual.includes(key));
  const unexpected = actual.filter((key) => !allowed.includes(key));
  expect({ label, missing, unexpected }).toEqual({ label, missing: [], unexpected: [] });
}

function expectExactKeys(value: unknown, expected: readonly string[], label: string): void {
  expect(isRecord(value), `${label} must be a plain object`).toBe(true);
  expect(Object.keys(value as Record<string, unknown>).sort(), label).toEqual([...expected].sort());
}

function expectSchemaVersion(value: unknown, label: string): void {
  expect(isRecord(value), `${label} must be a plain object`).toBe(true);
  expect((value as Record<string, unknown>)["schemaVersion"], `${label}.schemaVersion`).toBe("1.0");
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "ignore" });
}

function createTempGitRepo(fixtureDir: string): { readonly repoDir: string; readonly outer: string } {
  const outer = makeTempDir("fasc-schema-drift-");
  const repoDir = path.join(outer, "repo");
  fs.cpSync(path.join(REPO_ROOT, fixtureDir), repoDir, { recursive: true });
  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["config", "user.name", "Fasc Schema Drift"]);
  runGit(repoDir, ["config", "user.email", "drift@fasc.local"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: schema drift fixture"]);
  return { repoDir, outer };
}

const deterministicMissingGo: GoProcessRunner = async () =>
  err({ code: "SPAWN_FAILED", message: "simulated absent go binary" });

function createIsolatedApp(outer: string): Application {
  return createApplication({
    storageMode: "file",
    stateRoot: path.join(outer, "state"),
    sandboxOptions: { managedTempRoot: path.join(outer, "sandbox") },
    languageAdapters: [
      createTypeScriptLanguageAdapter(),
      createPythonLanguageAdapter(),
      createGoLanguageAdapter({ verification: { processRunner: deterministicMissingGo } }),
    ],
  });
}

function toWorkspacePath(raw: string): WorkspacePath {
  const result = createWorkspacePath(raw);
  if (!result.ok) {
    throw new Error(`fixture path rejected: ${raw}`);
  }
  return result.value;
}

function buildRenameOperation(repoDir: string, relPath: string, nextContent: string): PatchFileOperationInput {
  const before = fs.readFileSync(path.join(repoDir, relPath), "utf8");
  return {
    kind: "replace_full",
    path: toWorkspacePath(relPath),
    content: nextContent,
    expectedBeforeFingerprint: computeContentFingerprint(before),
  };
}

const DISABLED_GATES_POLICY: VerificationPolicy = {
  ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
  gates: {
    typecheck: { enabled: false, required: false },
    public_api: { enabled: false, required: false },
    architecture_fitness: { enabled: false, required: false },
    external_checks: { enabled: false, required: false },
    project_tests: { enabled: false, required: false },
  },
};

/** Tier 0 only: no external tool subprocess and no target-repository test script. */
const TIER0_VERIFY_POLICY: VerificationPolicy = {
  ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
  gates: {
    typecheck: { enabled: true, required: true },
    public_api: { enabled: true, required: true },
    architecture_fitness: { enabled: true, required: true },
    external_checks: { enabled: false, required: false },
    project_tests: { enabled: false, required: false },
  },
};

function collectCacheEnvelopeFiles(stateRoot: string): readonly string[] {
  const cacheRoot = path.join(stateRoot, "cache");
  if (!fs.existsSync(cacheRoot)) {
    return [];
  }
  const found: string[] = [];
  for (const repoHash of fs.readdirSync(cacheRoot)) {
    const repoDir = path.join(cacheRoot, repoHash);
    if (!fs.statSync(repoDir).isDirectory()) continue;
    for (const fileName of fs.readdirSync(repoDir)) {
      if (fileName.endsWith(".json")) {
        found.push(path.join(repoDir, fileName));
      }
    }
  }
  return found.sort();
}

/* ------------------------------------------------------------------ */
/* Tests                                                                */
/* ------------------------------------------------------------------ */

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("frozen v2.2 JSON schema drift (schemaVersion 1.0)", () => {
  it("keeps every persisted schema version constant at its frozen value", () => {
    expect(EVIDENCE_SCHEMA_VERSION).toBe("1.0");
    expect(ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION).toBe("1.0");
    // R4 changes gate semantics and cache identity; pre-R4 snapshots must not be reused.
    expect(ANALYSIS_SNAPSHOT_ANALYZER_VERSION).toBe("2.3.0");
  });

  it("keeps the cold/hot initial baseline portable and structurally frozen", () => {
    const raw = fs.readFileSync(COLD_HOT_BASELINE_PATH, "utf8");
    expect(raw, "baseline must not embed a machine path").not.toMatch(/[A-Za-z]:\\\\/);
    expect(raw, "baseline must not embed a POSIX absolute path").not.toMatch(/"\/(?:home|Users|tmp|var)\//);
    expect(raw, "baseline must not embed the private benchmark repository").not.toContain("fasc-benchmark");
    const parsed: unknown = JSON.parse(raw);
    expectExactKeys(parsed, COLD_HOT_TOP_LEVEL_REQUIRED, "cold-hot baseline");
    const record = parsed as Record<string, unknown>;
    expect(record["schemaVersion"]).toBe("1.0");
    expect(record["measurement"]).toBe("analyze-cli-cold-hot");
    expect(typeof record["fixture"]).toBe("string");
    expect(String(record["fixture"])).not.toContain("\\");
    expect(String(record["fixture"])).not.toMatch(/^\//);
    expectExactKeys(record["summary"], COLD_HOT_SUMMARY_REQUIRED, "cold-hot summary");
    const samples = record["samples"] as Record<string, unknown>;
    const coldMs = samples["coldMs"] as readonly unknown[];
    const hotMs = samples["hotMs"] as readonly unknown[];
    expect(coldMs.length).toBeGreaterThan(0);
    expect(hotMs.length).toBe(coldMs.length);
    for (const value of [...coldMs, ...hotMs]) {
      expect(typeof value).toBe("number");
    }
    expect((record["summary"] as Record<string, unknown>)["coldHotOutputIdentical"]).toBe(true);
  });

  it("keeps analyze / verify / safe-refactor / evidence / cache JSON key sets unchanged", async () => {
    const { repoDir, outer } = createTempGitRepo(FIXTURE_DIR);
    const stateRoot = path.join(outer, "state");
    const app = createIsolatedApp(outer);

    try {
      const analyzeResult = await app.analyzeWorkspace({ targetPath: repoDir });
      expect(analyzeResult.ok, "analyzeWorkspace must succeed on the drift fixture").toBe(true);
      if (!analyzeResult.ok) return;
      const analyzeReport: unknown = analyzeResult.value;
      expectSchemaVersion(analyzeReport, "AnalyzeWorkspaceReport");
      expectFrozenKeys(analyzeReport, ANALYZE_REPORT_REQUIRED, ANALYZE_REPORT_ALLOWED, "AnalyzeWorkspaceReport");
      expectExactKeys((analyzeReport as Record<string, unknown>)["health"], HEALTH_REQUIRED, "health");
      expectFrozenKeys(
        (analyzeReport as Record<string, unknown>)["workspace"],
        WORKSPACE_DESCRIPTOR_REQUIRED,
        WORKSPACE_DESCRIPTOR_ALLOWED,
        "WorkspaceDescriptor",
      );
      const graph = (analyzeReport as Record<string, unknown>)["dependencyGraph"];
      expectExactKeys(graph, DEPENDENCY_GRAPH_REQUIRED, "DependencyGraphReport");
      const graphRecord = graph as Record<string, unknown>;
      expectExactKeys(graphRecord["summary"], DEPENDENCY_GRAPH_SUMMARY_REQUIRED, "DependencyGraphSummary");
      const edges = graphRecord["edges"] as readonly unknown[];
      expect(edges.length).toBeGreaterThan(0);
      expectExactKeys(edges[0], DEPENDENCY_EDGE_REQUIRED, "DependencyEdge");
      const files = graphRecord["files"] as readonly unknown[];
      expect(files.length).toBeGreaterThan(0);
      expectExactKeys(files[0], FILE_METRICS_REQUIRED, "FileMetrics");
      const unknowns = (analyzeReport as Record<string, unknown>)["unknowns"];
      expectExactKeys(unknowns, UNKNOWN_SCAN_REQUIRED, "UnknownScanReport");
      expectExactKeys(
        (unknowns as Record<string, unknown>)["summary"],
        UNKNOWN_SUMMARY_REQUIRED,
        "UnknownScanSummary",
      );

      const verifyResult = await app.verifyWorkspace({
        targetPath: repoDir,
        policy: TIER0_VERIFY_POLICY,
      });
      expect(verifyResult.ok, "verifyWorkspace must succeed on the drift fixture").toBe(true);
      if (!verifyResult.ok) return;
      const verifyReport: unknown = verifyResult.value;
      expectSchemaVersion(verifyReport, "VerifyWorkspaceReport");
      expectExactKeys(verifyReport, VERIFY_REPORT_REQUIRED, "VerifyWorkspaceReport");
      const verification = (verifyReport as Record<string, unknown>)["verification"];
      expectSchemaVersion(verification, "VerificationReport");
      expectExactKeys(verification, VERIFICATION_REPORT_REQUIRED, "VerificationReport");
      const verificationRecord = verification as Record<string, unknown>;
      expect(verificationRecord["policyDisclosure"]).toEqual({
        originallyRequired: ["typecheck", "public_api", "architecture_fitness"],
        effectivelyRequired: ["typecheck", "public_api", "architecture_fitness"],
        degradedGates: [], degraded: false, requireFullToolchain: false,
      });
      expectExactKeys(
        verificationRecord["policy"],
        VERIFICATION_POLICY_REQUIRED,
        "VerificationPolicy",
      );
      expectExactKeys(
        verificationRecord["summary"],
        VERIFICATION_SUMMARY_REQUIRED,
        "VerificationReportSummary",
      );
      const gates = verificationRecord["gates"] as readonly unknown[];
      expect(gates.length).toBeGreaterThan(0);
      expectExactKeys(gates[0], VERIFICATION_GATE_REQUIRED, "VerificationGateReport");

      const outcome = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dryRun: true,
        verificationPolicy: DISABLED_GATES_POLICY,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "general_refactor",
          operations: [
            buildRenameOperation(
              repoDir,
              "src/alpha.ts",
              fs.readFileSync(path.join(repoDir, "src/alpha.ts"), "utf8"),
            ),
          ],
        },
      });
      expectSchemaVersion(outcome, "SafeRefactorOutcome");
      expectFrozenKeys(outcome, SAFE_REFACTOR_BASE_REQUIRED, SAFE_REFACTOR_ALLOWED, "SafeRefactorOutcome");
      expect(outcome.status).toBe("dry_run_ready");
      expectFrozenKeys(
        outcome.plan,
        VERIFIED_PATCH_PLAN_REQUIRED,
        VERIFIED_PATCH_PLAN_ALLOWED,
        "VerifiedPatchPlan",
      );

      const evidenceResult = await app.getEvidence({ evidenceId: outcome.evidenceId });
      expect(evidenceResult.ok, "dry-run must persist a sanitized evidence record").toBe(true);
      if (!evidenceResult.ok) return;
      const evidence: unknown = evidenceResult.value;
      expectSchemaVersion(evidence, "RefactorEvidenceRecord");
      expectExactKeys(evidence, EVIDENCE_RECORD_REQUIRED, "RefactorEvidenceRecord");

      const pageResult = await app.listEvidenceSummaries({});
      expect(pageResult.ok, "listEvidenceSummaries must succeed").toBe(true);
      if (!pageResult.ok) return;
      expectExactKeys(pageResult.value, EVIDENCE_SUMMARY_PAGE_REQUIRED, "EvidenceSummaryPage");
      const items = (pageResult.value as unknown as Record<string, unknown>)["items"] as readonly unknown[];
      expect(items.length).toBeGreaterThan(0);
      expectExactKeys(items[0], EVIDENCE_SUMMARY_ITEM_REQUIRED, "EvidenceSummaryItem");

      const cacheFiles = collectCacheEnvelopeFiles(stateRoot);
      expect(cacheFiles.length, "analyze must persist at least one snapshot cache envelope").toBeGreaterThan(0);
      const envelope: unknown = JSON.parse(fs.readFileSync(cacheFiles[0] as string, "utf8"));
      expectExactKeys(envelope, CACHE_ENVELOPE_REQUIRED, "StoredCacheEnvelope");
      const envelopeRecord = envelope as Record<string, unknown>;
      expect(envelopeRecord["schemaVersion"]).toBe(ANALYSIS_SNAPSHOT_CACHE_SCHEMA_VERSION);
      expectExactKeys(envelopeRecord["key"], CACHE_KEY_REQUIRED, "ProjectSnapshotCacheKey");
      expectFrozenKeys(
        envelopeRecord["value"],
        CACHED_SNAPSHOT_REQUIRED,
        CACHED_SNAPSHOT_ALLOWED,
        "CachedProjectAnalysisSnapshot",
      );
    } finally {
      await app.dispose();
    }
  }, 120_000);
});
