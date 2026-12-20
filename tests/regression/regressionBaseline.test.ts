import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/adapters/cli/runCli.js";
import { createApplication } from "../../src/composition/createApplication.js";
import type { Application } from "../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import type {
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
} from "../../src/modules/patching/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../src/modules/verification/public.js";
import type {
  VerificationGateId,
  VerificationPolicy,
  VerificationReport,
} from "../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import { err } from "../../src/shared/result.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../src/shared/workspacePath.js";
import type { SafeRefactorOutcome } from "../../src/workflows/execute-safe-step/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const MANIFEST_PATH = path.join(THIS_DIR, "manifest.json");
const BASELINE_DIR = path.join(THIS_DIR, "baseline");
const RECORD_MODE = process.env["FASC_REGRESSION_RECORD"] === "1";

/* ------------------------------------------------------------------ */
/* Manifest contract                                                    */
/* ------------------------------------------------------------------ */

interface PatchOperationSpec {
  readonly kind: "create" | "replace_full" | "edit_hunks" | "delete";
  readonly path: string;
  readonly content?: string;
  readonly contentFile?: string;
  readonly hunks?: readonly { readonly oldText: string; readonly newText: string }[];
}

interface SafeRefactorPatchProbe {
  readonly kind: "safe-refactor-patch";
  readonly mode: PatchExecutionMode;
  readonly intent: PatchIntent;
  readonly dryRun?: boolean;
  readonly gates: readonly VerificationGateId[];
  readonly publicApiEntryFiles?: readonly string[];
  readonly publicApiMode?: "auto" | "package-exports" | "all-exports" | "application";
  readonly operations: readonly PatchOperationSpec[];
}

interface AnalyzeProbe {
  readonly kind: "analyze";
}

interface CliProbe {
  readonly kind: "cli";
  readonly argv: readonly string[];
  readonly patchFile?: string;
}

type Probe = SafeRefactorPatchProbe | AnalyzeProbe | CliProbe;

interface RegressionCase {
  readonly caseId: string;
  readonly role: "defect" | "control" | "promoted";
  readonly pairCaseId: string;
  readonly scenario: string;
  readonly originalBenchmarkId: string;
  readonly faultClassification: string;
  readonly supportScope: string;
  readonly ownerTask: string;
  readonly entryPoint: string;
  readonly fixtureDir: string;
  readonly probe: Probe;
  readonly expected: Record<string, unknown>;
  readonly evidenceCommand: string;
  readonly ciPromotion: { readonly mustMoveToRegularCi: boolean; readonly afterTask: string };
  readonly notes: readonly string[];
}

interface RegressionManifest {
  readonly schemaVersion: string;
  readonly baselineCommit: string;
  readonly cases: readonly RegressionCase[];
}

const MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as RegressionManifest;

/* ------------------------------------------------------------------ */
/* Isolated fixture plumbing                                            */
/* ------------------------------------------------------------------ */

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
  const outer = makeTempDir("fasc-regression-");
  const repoDir = path.join(outer, "repo");
  fs.cpSync(path.join(REPO_ROOT, fixtureDir), repoDir, { recursive: true });
  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["config", "user.name", "Fasc Regression Baseline"]);
  runGit(repoDir, ["config", "user.email", "regression@fasc.local"]);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "chore: regression baseline fixture"]);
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

function buildPolicy(enabled: readonly VerificationGateId[]): VerificationPolicy {
  const rule = (id: VerificationGateId): { enabled: boolean; required: boolean } => ({
    enabled: enabled.includes(id),
    required: enabled.includes(id),
  });
  return {
    ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
    gates: {
      typecheck: rule("typecheck"),
      public_api: rule("public_api"),
      architecture_fitness: rule("architecture_fitness"),
      external_checks: rule("external_checks"),
      project_tests: rule("project_tests"),
    },
  };
}

function toWorkspacePath(raw: string): WorkspacePath {
  const created = createWorkspacePath(raw);
  if (!created.ok) {
    throw new Error(`Invalid workspace path '${raw}' [${created.error.code}].`);
  }
  return created.value;
}

function resolveOperationContent(spec: PatchOperationSpec): string {
  if (spec.content !== undefined) return spec.content;
  if (spec.contentFile !== undefined) {
    return fs.readFileSync(path.join(REPO_ROOT, spec.contentFile), "utf8");
  }
  throw new Error(`Operation for '${spec.path}' declares neither content nor contentFile.`);
}

function buildOperations(
  repoDir: string,
  specs: readonly PatchOperationSpec[],
): readonly PatchFileOperationInput[] {
  return specs.map((spec): PatchFileOperationInput => {
    if (spec.kind === "create") {
      return { kind: "create", path: spec.path, content: resolveOperationContent(spec) };
    }
    const existing = fs.readFileSync(path.join(repoDir, spec.path), "utf8");
    const fingerprint = computeContentFingerprint(existing);
    if (spec.kind === "delete") {
      return { kind: "delete", path: spec.path, expectedBeforeFingerprint: fingerprint };
    }
    if (spec.kind === "replace_full") {
      return {
        kind: "replace_full",
        path: spec.path,
        expectedBeforeFingerprint: fingerprint,
        content: resolveOperationContent(spec),
      };
    }
    return {
      kind: "edit_hunks",
      path: spec.path,
      expectedBeforeFingerprint: fingerprint,
      hunks: spec.hunks ?? [],
    };
  });
}

/* ------------------------------------------------------------------ */
/* Observation extraction (deterministic fields only)                    */
/* ------------------------------------------------------------------ */

function exportKey(entry: { readonly entryFile: string; readonly name: string }): string {
  return `${entry.entryFile}::${entry.name}`;
}

function summarizePublicApiGate(report: VerificationReport | null): Record<string, unknown> | null {
  if (report === null) return null;
  const gate = report.gates.find((item) => item.gateId === "public_api");
  if (gate === undefined || gate.details.kind !== "public_api") return null;
  return {
    status: gate.status,
    reasonCode: gate.reasonCode,
    mode: gate.details.mode,
    added: gate.details.added.map(exportKey).sort(),
    removed: gate.details.removed.map(exportKey).sort(),
    changed: gate.details.changed.map(exportKey).sort(),
    // Narrow-scope disclosure is part of the honest observation whenever it exists; it is
    // omitted when empty so frozen defect baselines without disclosure stay byte-identical.
    ...(gate.details.uncoveredExports.length > 0
      ? { uncoveredExports: [...gate.details.uncoveredExports].sort() }
      : {}),
  };
}

function summarizeGateStatuses(report: VerificationReport | null): Record<string, string> {
  if (report === null) return {};
  const statuses: Record<string, string> = {};
  for (const gate of report.gates) statuses[gate.gateId] = gate.status;
  return statuses;
}

function summarizeOutcome(outcome: SafeRefactorOutcome): Record<string, unknown> {
  const report = "gateReport" in outcome ? outcome.gateReport : null;
  const plan = "plan" in outcome ? outcome.plan : null;
  const changedLines =
    plan !== null && plan.operation === "verifiedPatch"
      ? plan.blastRadiusSummary.totalChangedLines
      : null;
  return {
    outcomeStatus: outcome.status,
    reasonCode: "reason" in outcome ? outcome.reason.code : null,
    decision: report !== null ? report.decision : null,
    gateStatuses: summarizeGateStatuses(report),
    publicApi: summarizePublicApiGate(report),
    planChangedLines: changedLines,
  };
}

async function runSafeRefactorPatch(
  caseDef: RegressionCase,
  probe: SafeRefactorPatchProbe,
): Promise<Record<string, unknown>> {
  const { repoDir, outer } = createTempGitRepo(caseDef.fixtureDir);
  const app = createIsolatedApp(outer);
  try {
    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: probe.mode,
        intent: probe.intent,
        operations: buildOperations(repoDir, probe.operations),
      },
      ...(probe.dryRun === true ? { dryRun: true } : {}),
      verificationPolicy: buildPolicy(probe.gates),
      ...(probe.publicApiEntryFiles !== undefined
        ? { publicApiEntryFiles: probe.publicApiEntryFiles.map(toWorkspacePath) }
        : {}),
      ...(probe.publicApiMode !== undefined
        ? { publicApiScope: { mode: probe.publicApiMode } }
        : {}),
    });
    return summarizeOutcome(outcome);
  } finally {
    await app.dispose();
  }
}

async function runAnalyze(caseDef: RegressionCase): Promise<Record<string, unknown>> {
  const { repoDir, outer } = createTempGitRepo(caseDef.fixtureDir);
  const app = createIsolatedApp(outer);
  try {
    const analyzed = await app.analyzeWorkspace({ targetPath: repoDir });
    if (!analyzed.ok) {
      throw new Error(`analyzeWorkspace failed [${analyzed.error.code}]: ${analyzed.error.message}`);
    }
    const graph = analyzed.value.dependencyGraph;
    return {
      graphGranularity: graph.graphGranularity,
      edgeCount: graph.summary.edgeCount,
      cycleCount: graph.summary.cycleCount,
      edges: graph.edges.map((edge) => `${edge.from} -> ${edge.to} [${edge.kind}]`).sort(),
    };
  } finally {
    await app.dispose();
  }
}

interface ParsedCliOutcome {
  readonly status?: string;
  readonly plan?: { readonly blastRadiusSummary?: { readonly totalChangedLines?: number } };
}

async function runCliProbe(
  caseDef: RegressionCase,
  probe: CliProbe,
): Promise<Record<string, unknown>> {
  const { repoDir, outer } = createTempGitRepo(caseDef.fixtureDir);
  const app = createIsolatedApp(outer);
  const patchFile = probe.patchFile === undefined ? null : path.join(REPO_ROOT, probe.patchFile);
  let stdout = "";
  let stderr = "";
  try {
    const argv = probe.argv.map((token): string => {
      if (token === "{workspace}") return repoDir;
      if (token === "{patchFile}") {
        if (patchFile === null) throw new Error("Probe uses {patchFile} without patchFile.");
        return patchFile;
      }
      return token;
    });
    const exitCode = await runCli(["node", "fasc", ...argv], app, {
      writeStdout: (text) => {
        stdout += text;
      },
      writeStderr: (text) => {
        stderr += text;
      },
    });
    let parsed: ParsedCliOutcome | null = null;
    try {
      parsed = JSON.parse(stdout) as ParsedCliOutcome;
    } catch {
      parsed = null;
    }
    return {
      exitCode,
      stderr: stderr.trim(),
      stdoutStatus: parsed?.status ?? null,
      stdoutChangedLines: parsed?.plan?.blastRadiusSummary?.totalChangedLines ?? null,
    };
  } finally {
    await app.dispose();
  }
}

async function runProbe(caseDef: RegressionCase): Promise<Record<string, unknown>> {
  if (caseDef.probe.kind === "safe-refactor-patch") {
    return runSafeRefactorPatch(caseDef, caseDef.probe);
  }
  if (caseDef.probe.kind === "analyze") return runAnalyze(caseDef);
  return runCliProbe(caseDef, caseDef.probe);
}

/* ------------------------------------------------------------------ */
/* Suite                                                                */
/* ------------------------------------------------------------------ */

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function readFrozenBaseline(caseId: string): Record<string, unknown> | null {
  const file = path.join(BASELINE_DIR, `${caseId}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
}

function collectManifestPathFields(caseDef: RegressionCase): readonly string[] {
  const fields = [caseDef.fixtureDir, caseDef.evidenceCommand];
  if (caseDef.probe.kind === "cli" && caseDef.probe.patchFile !== undefined) {
    fields.push(caseDef.probe.patchFile);
  }
  if (caseDef.probe.kind === "safe-refactor-patch") {
    for (const op of caseDef.probe.operations) {
      if (op.contentFile !== undefined) fields.push(op.contentFile);
      fields.push(op.path);
    }
  }
  return fields;
}

describe("M28 regression baseline (frozen reproducible baseline + anti-misdiagnosis controls)", () => {
  it("declares a manifest whose inputs and expectations are stored separately", () => {
    expect(MANIFEST.schemaVersion).toBe("1.0");
    expect(MANIFEST.baselineCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(MANIFEST.cases.length).toBeGreaterThanOrEqual(16);

    const ids = new Set(MANIFEST.cases.map((item) => item.caseId));
    for (const caseDef of MANIFEST.cases) {
      expect(ids.has(caseDef.pairCaseId), `${caseDef.caseId} pair`).toBe(true);
      expect(caseDef.fixtureDir.startsWith("fixtures/regression/")).toBe(true);
      expect(fs.existsSync(path.join(REPO_ROOT, caseDef.fixtureDir))).toBe(true);
      expect(caseDef.ownerTask).toMatch(/^\d{2}$/);
      expect(caseDef.evidenceCommand.length).toBeGreaterThan(0);
      if (caseDef.role === "promoted") {
        // A promoted case must keep its anti-misdiagnosis control and must have been
        // declared as CI-promotable; it may never be silently demoted back to evidence.
        expect(caseDef.ciPromotion.mustMoveToRegularCi, `${caseDef.caseId} promotion flag`).toBe(
          true,
        );
        const pair = MANIFEST.cases.find((item) => item.caseId === caseDef.pairCaseId);
        expect(pair?.role, `${caseDef.caseId} control role`).toBe("control");
      }
      if (caseDef.role === "defect") {
        expect(
          readFrozenBaseline(caseDef.caseId),
          `${caseDef.caseId} defect evidence baseline`,
        ).not.toBeNull();
      }
    }
  });

  for (const caseDef of MANIFEST.cases) {
    it(`${caseDef.role}:${caseDef.caseId} — ${caseDef.scenario}`, async () => {
      const first = await runProbe(caseDef);
      const second = await runProbe(caseDef);

      // Reproducibility: two isolated runs must produce identical observations.
      expect(second, `${caseDef.caseId} is not reproducible`).toEqual(first);

      if (RECORD_MODE) {
        fs.mkdirSync(BASELINE_DIR, { recursive: true });
        fs.writeFileSync(
          path.join(BASELINE_DIR, `${caseDef.caseId}.json`),
          `${JSON.stringify(first, null, 2)}\n`,
          "utf8",
        );
        return;
      }

      if (caseDef.role === "control") {
        // Controls encode behaviour that is already correct; they must keep passing forever.
        expect(first, `${caseDef.caseId} control regressed`).toEqual(caseDef.expected);
        return;
      }

      if (caseDef.role === "promoted") {
        // Promoted defects are now mandatory regular regressions: the frozen baseline file
        // stays untouched as historical evidence, and the live observation must satisfy
        // the manifest expectation with full observation-key coverage.
        const coveredKeys = Object.keys(caseDef.expected)
          .map((key) => (key === "stderrMustContain" ? "stderr" : key))
          .sort();
        expect(Object.keys(first).sort(), `${caseDef.caseId} observation shape drifted`).toEqual(
          coveredKeys,
        );
        for (const [key, value] of Object.entries(caseDef.expected)) {
          if (key === "stderrMustContain") {
            for (const needle of value as readonly string[]) {
              expect(
                String(first["stderr"] ?? ""),
                `${caseDef.caseId} stderr must contain '${needle}'`,
              ).toContain(needle);
            }
            continue;
          }
          expect(first[key], `${caseDef.caseId} field '${key}'`).toEqual(value);
        }
        return;
      }

      const frozen = readFrozenBaseline(caseDef.caseId);
      expect(frozen, `missing frozen baseline for ${caseDef.caseId}`).not.toBeNull();
      // The frozen baseline is EVIDENCE of a known defect (see ownerTask), never an expectation.
      expect(first, `${caseDef.caseId} drifted from frozen baseline`).toEqual(frozen);
      // Guard against silently promoting the defective observation into an expectation.
      expect(
        JSON.stringify(first) === JSON.stringify(caseDef.expected),
        `${caseDef.caseId}: defect no longer reproduces — promote it to a mandatory regression`,
      ).toBe(false);
    }, 180_000);
  }

  it("keeps every manifest path workspace-relative POSIX and free of host absolute paths", () => {
    const offenders: string[] = [];
    for (const caseDef of MANIFEST.cases) {
      for (const field of collectManifestPathFields(caseDef)) {
        const isAbsolute = field.startsWith("/") || /^[A-Za-z]:/.test(field);
        const hasBackslash = field.includes("\\");
        const hasTraversal = field.split("/").includes("..");
        if (isAbsolute || hasBackslash || hasTraversal) {
          offenders.push(`${caseDef.caseId}:${field}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps fixtures self-contained (no sibling private repo, no host absolute path)", () => {
    const fixtureRoot = path.join(REPO_ROOT, "fixtures", "regression");
    const stack = [fixtureRoot];
    const offenders: string[] = [];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) continue;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const abs = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(abs);
          continue;
        }
        const text = fs.readFileSync(abs, "utf8");
        const hasSiblingRepo = text.includes("fasc-benchmark");
        const hasHostDrive = /[A-Za-z]:\\/.test(text);
        const hasParentEscape = text.includes("..\\");
        if (hasSiblingRepo || hasHostDrive || hasParentEscape) {
          offenders.push(path.relative(REPO_ROOT, abs).split(path.sep).join("/"));
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
