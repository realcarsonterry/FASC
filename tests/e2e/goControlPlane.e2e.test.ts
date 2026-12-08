import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../src/languages/go/public.js";
import { createPythonLanguageAdapter } from "../../src/languages/python/public.js";
import { createTypeScriptLanguageAdapter } from "../../src/languages/typescript/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import { deriveCacheRepoHash, resolveRepoCacheDir } from "../../src/platform/storage/index.js";
import { err } from "../../src/shared/result.js";
import type { WorkspacePath } from "../../src/shared/workspacePath.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../..");
const FIXTURE_DIR = path.join(REPO_ROOT, "fixtures", "messy-go-monolith");

const tempDirs: string[] = [];

function createTempGoGitRepo(): { readonly repoDir: string; readonly stateDir: string } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-go-e2e-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  fs.cpSync(FIXTURE_DIR, repoDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const git = (args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd: repoDir, stdio: "ignore" });
  };
  git(["init", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["config", "user.name", "Fasc Go Test"]);
  git(["config", "user.email", "go-test@fasc.local"]);
  git(["add", "."]);
  git(["commit", "-m", "chore: initial messy Go monolith"]);

  // Add a second commit touching engine.go so P7 Git evolution signals are populated
  const enginePath = path.join(repoDir, "internal", "billing", "engine.go");
  fs.appendFileSync(enginePath, "\n// evolution touch\n", "utf8");
  git(["add", "."]);
  git(["commit", "-m", "feat(billing): touch god engine file"]);

  return { repoDir, stateDir };
}

function sha256File(absPath: string): string {
  return computeContentFingerprint(fs.readFileSync(absPath, "utf8"));
}

function listRemainingWorktrees(repoDir: string): string[] {
  const out = execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: repoDir,
    encoding: "utf8",
  });
  return out
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("P8/M21 Go control-plane full E2E acceptance (fixtures/messy-go-monolith)", () => {
  it("runs discover -> assess_architecture -> slice -> 3 negative rollbacks -> positive verified patch commit -> cache invalidation -> safeRollback --apply", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo();
    // Deterministic missing-go runner so CI runs identically with or without local Go binary
    const deterministicMissingGo: GoProcessRunner = async () =>
      err({ code: "SPAWN_FAILED", message: "simulated absent go binary" });

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createTypeScriptLanguageAdapter(),
        createPythonLanguageAdapter(),
        createGoLanguageAdapter({ verification: { processRunner: deterministicMissingGo } }),
      ],
    });

    // 1. Discover workspace -> Go detected as full_control_plane with package granularity
    const discovered = await app.discoverWorkspace({ targetPath: repoDir });
    expect(discovered.ok).toBe(true);
    if (!discovered.ok) return;
    expect(discovered.value.projects.map((p) => p.projectId)).toEqual(["go:."]);
    expect(discovered.value.projects[0]?.graphGranularity).toBe("package");
    const goStack = discovered.value.stackInventory.languages.find((l) => l.language === "go");
    expect(goStack?.supportLevel).toBe("full_control_plane");

    // 2. Analyze workspace -> package granularity, 0 false cycles despite same-package engine.go <-> helper.go
    const analyzed = await app.analyzeWorkspace({ targetPath: repoDir });
    expect(analyzed.ok).toBe(true);
    if (!analyzed.ok) return;
    expect(analyzed.value.dependencyGraph.graphGranularity).toBe("package");
    expect(analyzed.value.dependencyGraph.summary.cycleCount).toBe(0);
    expect(analyzed.value.dependencyGraph.summary.edgeCount).toBeGreaterThanOrEqual(2);

    // Persistent snapshot cache file must exist in <stateRoot>/cache/<repoHash>/ (0 files in repoDir)
    const repoCacheDir = resolveRepoCacheDir(
      stateDir,
      deriveCacheRepoHash(analyzed.value.workspace.workspaceId),
    );
    expect(fs.readdirSync(repoCacheDir).filter((f) => f.endsWith(".json")).length).toBeGreaterThanOrEqual(1);

    // 3. P7 assess_architecture reuses Git evolution + module topology on Go with ZERO extra code
    const assessed = await app.assessArchitecture({ targetPath: repoDir });
    expect(assessed.ok).toBe(true);
    if (!assessed.ok) return;
    expect(assessed.value.evolution.available).toBe(true);
    expect(assessed.value.moduleDependencies.summary.moduleCount).toBeGreaterThanOrEqual(3);
    expect(assessed.value.moduleDependencies.summary.moduleCycleCount).toBe(0);
    const categories = new Set(assessed.value.assessment.findings.map((f) => f.category));
    expect(categories.has("complexity_hotspot")).toBe(true);
    expect(categories.has("escape_hatch_erosion")).toBe(true);

    // 4. Surgical slice on god file internal/billing/engine.go
    const engineRel = "internal/billing/engine.go" as WorkspacePath;
    const sliced = await app.getRefactorSlice({ targetPath: repoDir, file: engineRel });
    expect(sliced.ok).toBe(true);
    if (!sliced.ok) return;
    expect(sliced.value.slice.relatedTestFiles).toContain("internal/billing/engine_test.go");
    expect(sliced.value.slice.externalConsumers.items.map((c) => c.file)).toContain("cmd/server/main.go");
    expect(sliced.value.slice.escapeHatchSummary.byCategory.linter_suppression).toBeGreaterThanOrEqual(1);
    expect(sliced.value.slice.escapeHatchSummary.byCategory.swallowed_error).toBeGreaterThanOrEqual(1);
    expect(
      sliced.value.slice.advice.sharedStateBottlenecks.some(
        (b) => b.bottleneckKind === "mutable_module_state" && b.name === "PendingInvoices",
      ),
    ).toBe(true);

    const engineAbs = path.join(repoDir, engineRel);
    const originalEngineContent = fs.readFileSync(engineAbs, "utf8");
    const originalEngineHash = sha256File(engineAbs);

    // 5a. Negative #1: Bad Go syntax -> rolled back, 0 bytes changed
    const badSyntax = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: engineRel,
            expectedBeforeFingerprint: originalEngineHash,
            content: "package billing\nfunc Broken( {\n",
          },
        ],
      },
    });
    expect(badSyntax.status).toBe("rolled_back");
    expect(sha256File(engineAbs)).toBe(originalEngineHash);
    expect(listRemainingWorktrees(repoDir)).toHaveLength(1);

    // 5b. Negative #2: Adding new //nolint directive -> blocked by ArchitectureFitnessGate & rolled back
    const newNolint = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: engineRel,
            expectedBeforeFingerprint: originalEngineHash,
            content: originalEngineContent.replace(
              "func ComputeBaseFee(amount int64) int64 {",
              "//nolint:revive\nfunc ComputeBaseFee(amount int64) int64 {",
            ),
          },
        ],
      },
    });
    expect(newNolint.status).toBe("rolled_back");
    expect(sha256File(engineAbs)).toBe(originalEngineHash);
    expect(listRemainingWorktrees(repoDir)).toHaveLength(1);

    // 5c. Negative #3: Breaking exported uppercase function signature -> blocked by PublicApiGate & rolled back
    const brokenApi = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "general_refactor",
        operations: [
          {
            kind: "replace_full",
            path: engineRel,
            expectedBeforeFingerprint: originalEngineHash,
            content: originalEngineContent.replace(
              "func ProcessInvoice(engine *BillingEngine, accountID string, amount int64) (int64, error)",
              "func ProcessInvoice(engine *BillingEngine, accountID string) (int64, error)",
            ),
          },
        ],
      },
    });
    expect(brokenApi.status).toBe("rolled_back");
    expect(sha256File(engineAbs)).toBe(originalEngineHash);
    expect(listRemainingWorktrees(repoDir)).toHaveLength(1);

    // 6. Positive extraction: extract internal helper into new internal/billing/pricing.go preserving Public API
    const helperRel = "internal/billing/helper.go" as WorkspacePath;
    const pricingRel = "internal/billing/pricing.go" as WorkspacePath;
    const helperAbs = path.join(repoDir, helperRel);
    const originalHelperContent = fs.readFileSync(helperAbs, "utf8");
    const originalHelperHash = sha256File(helperAbs);
    const updatedHelper = originalHelperContent.replace(
      "func computeAdjustedFee(amount int64, currency string) int64 {\n\tbase := ComputeBaseFee(amount)\n\tif normalizeCurrency(currency) == \"EUR\" {\n\t\treturn base + 25\n\t}\n\treturn base\n}\n",
      "",
    );
    const pricingContent = [
      "package billing",
      "",
      "func computeAdjustedFee(amount int64, currency string) int64 {",
      "\tbase := ComputeBaseFee(amount)",
      '\tif normalizeCurrency(currency) == "EUR" {',
      "\t\treturn base + 25",
      "\t}",
      "\treturn base",
      "}",
      "",
    ].join("\n");

    // Re-populate cache right before commit so we can assert immediate invalidation after commit
    await app.analyzeWorkspace({ targetPath: repoDir });
    expect(fs.readdirSync(repoCacheDir).filter((f) => f.endsWith(".json")).length).toBeGreaterThanOrEqual(1);

    const committed = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "verifiedPatch",
        mode: "refactor",
        intent: "extract_function",
        operations: [
          {
            kind: "replace_full",
            path: helperRel,
            expectedBeforeFingerprint: originalHelperHash,
            content: updatedHelper,
          },
          { kind: "create", path: pricingRel, content: pricingContent },
        ],
      },
      commitMessage: "refactor(billing): extract computeAdjustedFee into pricing.go",
    });
    expect(committed.status).toBe("committed");
    if (committed.status !== "committed") return;
    expect(fs.existsSync(path.join(repoDir, pricingRel))).toBe(true);
    expect(listRemainingWorktrees(repoDir)).toHaveLength(1);
    // Persistent snapshot cache MUST be invalidated immediately after commit
    expect(fs.readdirSync(repoCacheDir).filter((f) => f.endsWith(".json"))).toHaveLength(0);

    // 7. safeRollback --apply restores repo via non-destructive git revert and records rollback Evidence
    const rolledBack = await app.safeRollback({
      workspacePath: repoDir,
      evidenceId: committed.evidenceId,
      apply: true,
    });
    expect(rolledBack.ok).toBe(true);
    if (!rolledBack.ok) return;
    expect(rolledBack.value.dryRun).toBe(false);
    expect(rolledBack.value.revertCommitSha).toBeTruthy();
    expect(rolledBack.value.rollbackEvidenceId).toBeTruthy();
    expect(fs.existsSync(path.join(repoDir, pricingRel))).toBe(false);
    expect(fs.readFileSync(path.join(repoDir, helperRel), "utf8")).toBe(originalHelperContent);
  }, 60_000);
});
