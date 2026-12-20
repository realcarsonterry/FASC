import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../src/composition/createApplication.js";
import type {
  LanguageAdapter,
  LanguageAnalysisFactsSession,
  LanguageCapabilityMatrix,
  ProjectUnitDescriptor,
  RawAnalyzedFileFact,
  RawFileDependencyFact,
  SyntaxCheckDiagnostic,
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
  UnifiedPublicApiExportEntry,
} from "../../src/languages/contracts/public.js";
import { computeContentFingerprint } from "../../src/platform/fs/atomicWrite.js";
import { runProcess } from "../../src/platform/process/runProcess.js";
import { createLanguageId, formatProjectUnitId } from "../../src/shared/languageId.js";
import type { LanguageId } from "../../src/shared/languageId.js";
import { err, ok } from "../../src/shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../src/shared/workspacePath.js";

type ToyTypecheckMode = "missing" | "error" | "pass";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function wp(raw: string): WorkspacePath {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

function mustToyLanguageId(): LanguageId {
  const parsed = createLanguageId("toy");
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
}

async function asyncDelay(ms = 4): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const res = await runProcess({
    command: "git",
    args,
    cwd,
    envOverrides: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });
  if (!res.ok || res.value.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${res.ok ? res.value.stderr : res.error.message}`,
    );
  }
  return res.value.stdout.trim();
}

function collectToyFiles(rootAbs: string): readonly WorkspacePath[] {
  const found: WorkspacePath[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".toy")) {
        const rel = path.relative(rootAbs, full).replace(/\\/g, "/");
        found.push(wp(rel));
      }
    }
  };
  walk(rootAbs);
  return found.sort(compareWorkspacePaths);
}

function createFakeToyLanguageAdapter(options: {
  getTypecheckMode: () => ToyTypecheckMode;
}): LanguageAdapter {
  const toyLangId = mustToyLanguageId();
  const toyCapabilities: LanguageCapabilityMatrix = {
    languageId: toyLangId,
    displayName: "ToyLang",
    graphGranularity: "file",
    typecheckSource: "external_toolchain",
    capabilities: {
      dependency_graph: { id: "dependency_graph", status: "supported", executionTier: "tier0_static" },
      symbols_and_references: { id: "symbols_and_references", status: "partial", executionTier: "tier0_static" },
      refactor_slice: { id: "refactor_slice", status: "supported", executionTier: "tier0_static" },
      verified_patch: { id: "verified_patch", status: "supported", executionTier: "tier0_static" },
      native_move_symbol: { id: "native_move_symbol", status: "unsupported", executionTier: "tier0_static" },
      native_rename_symbol: { id: "native_rename_symbol", status: "unsupported", executionTier: "tier0_static" },
      gate_typecheck: {
        id: "gate_typecheck",
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["toy-check"],
      },
      gate_public_api: { id: "gate_public_api", status: "supported", executionTier: "tier0_static" },
      gate_architecture_fitness: { id: "gate_architecture_fitness", status: "supported", executionTier: "tier0_static" },
      gate_project_tests: {
        id: "gate_project_tests",
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["toy-test"],
      },
      gate_external_checks: {
        id: "gate_external_checks",
        status: "requires_toolchain",
        executionTier: "tier1_exec",
        requiredTools: ["toy-lint"],
      },
      dead_code_analysis: {
        id: "dead_code_analysis",
        status: "unsupported",
        executionTier: "tier1_exec",
      },
    },
  };

  return {
    languageId: toyLangId,
    capabilities: toyCapabilities,
    detector: {
      languageId: toyLangId,
      executionTier: "tier0_static",
      async detectProjects(boundary) {
        await asyncDelay();
        const cfgAbs = path.join(boundary.workspaceRootAbs, "toy.config.json");
        if (!fs.existsSync(cfgAbs)) return ok([]);
        const projectIdRes = formatProjectUnitId({ languageId: toyLangId, rootPath: "." });
        if (!projectIdRes.ok) {
          return err({
            code: "PROJECT_DETECTION_FAILED",
            languageId: toyLangId,
            message: projectIdRes.error.message,
          });
        }
        const unit: ProjectUnitDescriptor = {
          projectId: projectIdRes.value,
          language: toyLangId,
          ecosystem: "generic",
          displayName: "ToyLang (root)",
          rootPath: ".",
          configFiles: [wp("toy.config.json")],
          sourceRoots: ["."],
          manifestPath: wp("toy.config.json"),
          graphGranularity: "file",
        };
        return ok([unit]);
      },
    },
    analysis: {
      languageId: toyLangId,
      executionTier: "tier0_static",
      async openSession(input) {
        // Simulate asynchronous WASM grammar initialization
        await asyncDelay();
        let disposed = false;

        const session: LanguageAnalysisFactsSession = {
          languageId: toyLangId,
          projectId: input.projectUnit.projectId,
          async extractProjectFacts() {
            await asyncDelay();
            if (disposed) throw new Error("Toy session already disposed.");
            const toyFiles = collectToyFiles(input.workspaceRootAbs);
            const files: RawAnalyzedFileFact[] = [];
            const dependencies: RawFileDependencyFact[] = [];
            const escapeHatches: UnifiedEscapeHatchFinding[] = [];
            const fileComplexity: UnifiedFileComplexityMetrics[] = [];
            const relatedTestsByFile: Record<string, readonly WorkspacePath[]> = {};

            for (const file of toyFiles) {
              const content = fs.readFileSync(path.join(input.workspaceRootAbs, file), "utf8");
              const lines = content.split(/\r?\n/);
              const effectiveLines = lines.filter((line) => line.trim().length > 0).length;
              files.push({
                path: file,
                effectiveLines,
                isTestFile: file.startsWith("tests/"),
              });
              fileComplexity.push({
                file,
                effectiveLines,
                maxFunctionLines: effectiveLines,
                maxFunctionLinesName: "main",
                maxFunctionLinesLine: 1,
                maxCyclomaticComplexity: 2,
                maxComplexityFunctionName: "main",
                maxComplexityFunctionLine: 1,
              });
              relatedTestsByFile[file] = [];

              lines.forEach((line, idx) => {
                const importMatch = /^\s*import\s+"([^"]+)"/.exec(line);
                if (importMatch?.[1] !== undefined) {
                  dependencies.push({
                    from: file,
                    to: wp(importMatch[1]),
                    kind: "runtime",
                  });
                }
                if (line.includes("toy_ignore")) {
                  escapeHatches.push({
                    category: "checker_suppression",
                    rawKind: "toy_ignore",
                    file,
                    position: { line: idx + 1, column: 1 },
                    detail: "ToyLang directive 'toy_ignore' suppresses static verification.",
                  });
                }
              });
            }

            return ok({
              languageId: toyLangId,
              projectId: input.projectUnit.projectId,
              graphGranularity: "file",
              files,
              dependencies,
              unknowns: [],
              escapeHatches,
              fileComplexity,
              relatedTestsByFile,
              limitations: ["ToyLang fake static analyzer parses import/export lines only."],
            });
          },
          async extractSliceFacts(sliceInput) {
            await asyncDelay();
            return ok({
              file: sliceInput.file,
              focusSymbolId: null,
              complexity: {
                file: sliceInput.file,
                effectiveLines: 10,
                maxFunctionLines: 5,
                maxFunctionLinesName: "main",
                maxFunctionLinesLine: 1,
                maxCyclomaticComplexity: 1,
                maxComplexityFunctionName: "main",
                maxComplexityFunctionLine: 1,
              },
              escapeHatches: [],
              symbols: [],
              internalEdges: [],
              cycleSymbolEdges: [],
              externalConsumers: { totalConsumers: 0, maxConsumers: 50, truncated: false, items: [] },
              projectConfigSummary: {
                languageId: toyLangId,
                projectId: input.projectUnit.projectId,
                rootPath: ".",
                configFiles: [wp("toy.config.json")],
                moduleResolutionStyle: "toy-relative",
              },
              relatedTestFiles: [],
              unknowns: [],
              limitations: [],
            });
          },
          async listSymbols() {
            await asyncDelay();
            return ok([]);
          },
          async findReferences() {
            await asyncDelay();
            return err({
              code: "SYMBOL_NOT_FOUND",
              languageId: toyLangId,
              message: "No symbol indexed in toy fake.",
            });
          },
          async capturePublicApi() {
            await asyncDelay();
            const entry = wp("src/index.toy");
            const abs = path.join(input.workspaceRootAbs, entry);
            const exports: UnifiedPublicApiExportEntry[] = [];
            if (fs.existsSync(abs)) {
              const content = fs.readFileSync(abs, "utf8");
              for (const line of content.split(/\r?\n/)) {
                const match = /^\s*export\s+fn\s+([a-zA-Z0-9_]+)\(([^)]*)\)/.exec(line);
                if (match?.[1] !== undefined) {
                  const signature = `fn(${match[2] ?? ""})`;
                  exports.push({
                    entryFile: entry,
                    name: match[1],
                    category: "callable",
                    signature,
                    comparisonSignature: signature,
                    comparisonIndeterminateReason: null,
                    identity: {
                      projectId: input.projectUnit.projectId,
                      scopeId: ".",
                      qualifiedName: match[1],
                    },
                    reExportSource: null,
                  });
                }
              }
            }
            return ok({
              schemaVersion: "3.0",
              identityVersion: "toy-identity-1.0",
              scopeFingerprint: "toy-scope-fp-1",
              languageId: toyLangId,
              entryFiles: [entry],
              scope: {
                projectId: input.projectUnit.projectId,
                mode: "auto",
                logicalEntries: ["."],
                entryFiles: [entry],
                buildConditionFingerprint: "toy-static",
              },
              coverage: { protectedCount: exports.length, limitations: [] },
              analyzer: { name: "toy-static", version: "0.1.0" },
              configFingerprint: { hash: "toy0000000000001", options: { strict: true } },
              exportCount: exports.length,
              exports,
            });
          },
          async dispose() {
            await asyncDelay();
            disposed = true;
          },
        };
        return ok(session);
      },
    },
    syntaxAndPatch: {
      languageId: toyLangId,
      executionTier: "tier0_static",
      async verifyWrittenSyntax(files) {
        await asyncDelay();
        const diagnostics: SyntaxCheckDiagnostic[] = [];
        for (const item of files) {
          const lines = item.content.split(/\r?\n/);
          lines.forEach((line, idx) => {
            if (line.includes("SYNTAX_ERROR")) {
              diagnostics.push({
                file: item.file,
                line: idx + 1,
                column: 1,
                message: "Unexpected SYNTAX_ERROR token in ToyLang source.",
              });
            }
          });
        }
        return diagnostics.length === 0 ? { ok: true } : { ok: false, diagnostics };
      },
      isTestFilePath: (filePath) => filePath.startsWith("tests/") || filePath.endsWith(".test.toy"),
      isManagedSourceFile: (filePath) => filePath.endsWith(".toy"),
      getIgnoredScanDirs: () => [".git", "dist"],
    },
    verification: {
      languageId: toyLangId,
      typecheckTier: "tier1_exec",
      projectTestsTier: "tier1_exec",
      async probeToolchain() {
        await asyncDelay();
        const mode = options.getTypecheckMode();
        return {
          typecheck:
            mode === "missing"
              ? {
                  available: false,
                  toolName: "toy-check",
                  version: null,
                  detail: "External tool 'toy-check' is not installed on PATH.",
                }
              : {
                  available: true,
                  toolName: "toy-check",
                  version: "1.0.0",
                  detail: "toy-check 1.0.0 ready.",
                },
          projectTests: {
            available: false,
            toolName: "toy-test",
            version: null,
            detail: "No toy-test runner configured in this project.",
          },
        };
      },
      async collectTypeDiagnostics(input) {
        await asyncDelay();
        const mode = options.getTypecheckMode();
        if (mode === "missing") {
          return err({
            code: "TOOLCHAIN_UNAVAILABLE",
            languageId: toyLangId,
            message: "External tool 'toy-check' is not installed on PATH.",
          });
        }
        const isCandidateError =
          mode === "error" &&
          fs
            .readFileSync(path.join(input.workspaceRootAbs, "src/a.toy"), "utf8")
            .includes("TYPE_BUG");
        return ok({
          languageId: toyLangId,
          projectId: input.projectUnit.projectId,
          analyzer: { name: "toy-check", version: "1.0.0" },
          summary: {
            total: isCandidateError ? 1 : 0,
            errorCount: isCandidateError ? 1 : 0,
            warningCount: 0,
            suggestionCount: 0,
            messageCount: 0,
          },
          diagnostics: isCandidateError
            ? [
                {
                  code: "TOY001",
                  category: "error",
                  message: "Type mismatch on TYPE_BUG expression.",
                  file: wp("src/a.toy"),
                  position: { line: 2, column: 1 },
                  source: "toy-check",
                },
              ]
            : [],
        });
      },
      async resolveTestCommand() {
        await asyncDelay();
        return {
          kind: "skipped",
          reasonCode: "NO_TEST_RUNNER",
          message: "No toy-test runner is configured.",
        };
      },
      describeLockBehaviorTestRequirement: () =>
        "Configure a 'toy-test' command in toy.config.json before using lock_behavior.",
    },
    worktreeDependency: null,
    nativeTransform: null,
  };
}

async function createToyGitRepo(): Promise<{
  readonly repoDir: string;
  readonly stateRoot: string;
  readonly managedTempRoot: string;
}> {
  const repoDir = createTempDir("fasc-toy-repo-");
  const stateRoot = createTempDir("fasc-toy-state-");
  const managedTempRoot = createTempDir("fasc-toy-wt-");

  const files: Record<string, string> = {
    "toy.config.json": JSON.stringify({ name: "toy-demo", version: "0.1.0" }, null, 2),
    "src/index.toy": 'import "src/a.toy"\nexport fn runDemo(x)\n',
    "src/a.toy": 'import "src/b.toy"\nexport fn computeA(x)\n  return x + 1\n',
    "src/b.toy": 'import "src/a.toy"\nexport fn computeB(x)\n  return x * 2\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  await runGit(repoDir, ["init", "-b", "main"]);
  await runGit(repoDir, ["config", "user.name", "Toy Tester"]);
  await runGit(repoDir, ["config", "user.email", "toy@example.test"]);
  await runGit(repoDir, ["config", "commit.gpgsign", "false"]);
  await runGit(repoDir, ["add", "."]);
  await runGit(repoDir, ["commit", "-m", "chore: initial toy repo with cycle"]);
  return { repoDir, stateRoot, managedTempRoot };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeToyEdit(
  repoDir: string,
  oldText: string,
  newText: string,
) {
  const beforeFp = computeContentFingerprint(
    fs.readFileSync(path.join(repoDir, "src/a.toy"), "utf8"),
  );
  return {
    kind: "verifiedPatch" as const,
    mode: "refactor" as const,
    intent: "general_refactor" as const,
    operations: [
      {
        kind: "edit_hunks" as const,
        path: "src/a.toy",
        expectedBeforeFingerprint: beforeFp,
        hunks: [{ oldText, newText }],
      },
    ],
  };
}

async function verifySteps1And2(
  app: ReturnType<typeof createApplication>,
  repoDir: string,
): Promise<void> {
  // Step 1: doctorWorkspace discovers 'toy' project + capability matrix (zero tsconfig.json yet healthy)
  const doctor = await app.doctorWorkspace({ targetPath: repoDir });
  expect(doctor.ok).toBe(true);
  if (!doctor.ok) throw new Error(doctor.error.message);
  expect(doctor.value.status).toBe("healthy");
  expect(doctor.value.descriptor.tsconfigPath).toBeNull();
  expect(doctor.value.descriptor.projects).toHaveLength(1);
  expect(doctor.value.descriptor.projects[0]?.language).toBe("toy");
  expect(doctor.value.capabilities?.map((m) => m.languageId)).toEqual(["toy"]);
  expect(doctor.value.capabilities?.[0]?.capabilities.gate_typecheck.status).toBe(
    "requires_toolchain",
  );

  // Step 2: analyzeWorkspace & planRefactor reuse Core Tarjan on .toy cycle and prepend lock_behavior
  const analyzed = await app.analyzeWorkspace({ targetPath: repoDir });
  expect(analyzed.ok).toBe(true);
  if (!analyzed.ok) throw new Error(analyzed.error.message);
  expect(analyzed.value.dependencyGraph.summary.cycleCount).toBe(1);
  expect(analyzed.value.dependencyGraph.cycles[0]?.files).toEqual(["src/a.toy", "src/b.toy"]);

  const planned = await app.planRefactor({ targetPath: repoDir });
  expect(planned.ok).toBe(true);
  if (!planned.ok) throw new Error(planned.error.message);
  const lockOrder = planned.value.plan.workOrders.find(
    (wo) => wo.recommendedMode === "lock_behavior",
  );
  const breakOrder = planned.value.plan.workOrders.find(
    (wo) => wo.recommendedIntent === "break_cycle",
  );
  expect(lockOrder).toBeDefined();
  expect(breakOrder).toBeDefined();
  expect(lockOrder!.priority).toBeLessThan(breakOrder!.priority);
  expect(breakOrder!.prerequisites).toContain(lockOrder!.orderId);
}

async function verifyStep3ToolchainAndCommit(
  app: ReturnType<typeof createApplication>,
  repoDir: string,
  setMode: (mode: ToyTypecheckMode) => void,
): Promise<{ readonly committedEvidenceId: string; readonly headAfterCommit: string }> {
  const headBeforeCommit = await runGit(repoDir, ["rev-parse", "HEAD"]);
  const strictBlocked = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    requireFullToolchain: true,
    transform: makeToyEdit(repoDir, "return x + 1", "return x + 10"),
  });
  expect(strictBlocked.status).toBe("rolled_back");
  if (strictBlocked.status !== "rolled_back") throw new Error("expected rollback");
  expect(strictBlocked.reason.code).toBe("VERIFICATION_INCONCLUSIVE");
  const strictTc = strictBlocked.gateReport?.gates.find((g) => g.gateId === "typecheck");
  expect(strictTc?.status).toBe("skipped");
  expect(strictTc?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
  expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headBeforeCommit);

  const committed = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    transform: makeToyEdit(repoDir, "return x + 1", "return x + 10"),
  });
  expect(committed.status).toBe("committed");
  if (committed.status !== "committed") throw new Error("expected commit");
  const degradedTc = committed.gateReport.gates.find((g) => g.gateId === "typecheck");
  expect(degradedTc?.status).toBe("skipped");
  expect(degradedTc?.reasonCode).toBe("TOOL_NOT_AVAILABLE");
  const savedEvidence = await app.getEvidence({ evidenceId: committed.evidenceId });
  expect(savedEvidence.ok).toBe(true);
  if (savedEvidence.ok) {
    expect(
      savedEvidence.value.limitations.some((line) => line.includes("TOOL_NOT_AVAILABLE")),
    ).toBe(true);
  }
  const headAfterCommit = await runGit(repoDir, ["rev-parse", "HEAD"]);
  expect(headAfterCommit).not.toBe(headBeforeCommit);

  setMode("error");
  const typeErrorBlocked = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    transform: makeToyEdit(repoDir, "return x + 10", "return TYPE_BUG"),
  });
  expect(typeErrorBlocked.status).toBe("rolled_back");
  if (typeErrorBlocked.status === "rolled_back") {
    expect(typeErrorBlocked.reason.code).toBe("VERIFICATION_BLOCKED");
    const errTc = typeErrorBlocked.gateReport?.gates.find((g) => g.gateId === "typecheck");
    expect(errTc?.status).toBe("failed");
    expect(errTc?.reasonCode).toBe("NEW_TYPE_ERRORS");
  }
  expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headAfterCommit);

  setMode("pass");
  const verifyPass = await app.verifyWorkspace({ targetPath: repoDir });
  expect(verifyPass.ok).toBe(true);
  if (verifyPass.ok) {
    const passTc = verifyPass.value.verification.gates.find((g) => g.gateId === "typecheck");
    expect(passTc?.status).toBe("passed");
  }
  return { committedEvidenceId: committed.evidenceId, headAfterCommit };
}

async function verifySteps4To6(
  app: ReturnType<typeof createApplication>,
  repoDir: string,
  committedEvidenceId: string,
  headAfterCommit: string,
): Promise<void> {
  // Step 4a: Bad syntax -> intercepted by async syntax check + reverse local rollback
  const syntaxRejected = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    transform: makeToyEdit(repoDir, "return x + 10", "SYNTAX_ERROR"),
  });
  expect(syntaxRejected.status).toBe("rolled_back");
  if (syntaxRejected.status === "rolled_back") {
    expect(syntaxRejected.reason.code).toBe("POST_WRITE_PARSE_FAILED");
  }
  expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headAfterCommit);

  // Step 4b: New 'toy_ignore' escape hatch -> blocked by ArchitectureFitnessGate & rolled back
  const hatchBlocked = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    transform: makeToyEdit(repoDir, "return x + 10", "// toy_ignore\n  return x + 10"),
  });
  expect(hatchBlocked.status).toBe("rolled_back");
  if (hatchBlocked.status === "rolled_back") {
    expect(hatchBlocked.reason.code).toBe("VERIFICATION_BLOCKED");
    const fitnessGate = hatchBlocked.gateReport?.gates.find(
      (g) => g.gateId === "architecture_fitness",
    );
    expect(fitnessGate?.status).toBe("failed");
    expect(fitnessGate?.reasonCode).toBe("ANTI_CHEAT_ESCAPE_HATCH_ADDED");
  }
  expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headAfterCommit);

  // Step 5: moveSymbol on nativeTransform: null language -> fail-closed CAPABILITY_UNSUPPORTED
  const unsupportedMove = await app.executeSafeRefactorStep({
    targetPath: repoDir,
    transform: {
      kind: "moveSymbol",
      symbolId: "sym:v1|src/a.toy|function|computeA",
      targetFile: "src/c.toy",
    },
  });
  expect(unsupportedMove.status).toBe("blocked");
  if (unsupportedMove.status === "blocked") {
    expect(unsupportedMove.reason.code).toBe("CAPABILITY_UNSUPPORTED");
  }

  // Step 6: safeRollback --apply -> non-destructive git revert + rollback Evidence recorded
  const rolledBack = await app.safeRollback({
    workspacePath: repoDir,
    evidenceId: committedEvidenceId,
    apply: true,
  });
  expect(rolledBack.ok).toBe(true);
  if (!rolledBack.ok) throw new Error(rolledBack.error.message);
  expect(rolledBack.value.dryRun).toBe(false);
  expect(rolledBack.value.revertCommitSha).not.toBeNull();
  expect(rolledBack.value.rollbackEvidenceId).not.toBeNull();
  expect(fs.readFileSync(path.join(repoDir, "src/a.toy"), "utf8")).toContain("return x + 1");

  const rollbackEvidence = await app.getEvidence({
    evidenceId: rolledBack.value.rollbackEvidenceId!,
  });
  expect(rollbackEvidence.ok).toBe(true);
  if (rollbackEvidence.ok) {
    expect(rollbackEvidence.value.operation).toBe("rollback");
    expect(rollbackEvidence.value.outcome).toBe("committed");
  }
}

describe("multilanguage control plane E2E with async FakeLanguageAdapter ('toy')", () => {
  it("completes the full 6-step loop on a zero-tsconfig Git repo without any TS hardcoding", async () => {
    const { repoDir, stateRoot, managedTempRoot } = await createToyGitRepo();
    let typecheckMode: ToyTypecheckMode = "missing";
    const fakeToyAdapter = createFakeToyLanguageAdapter({
      getTypecheckMode: () => typecheckMode,
    });

    const app = createApplication({
      storageMode: "file",
      stateRoot,
      sandboxOptions: { managedTempRoot },
      languageAdapters: [fakeToyAdapter],
    });

    await verifySteps1And2(app, repoDir);
    const { committedEvidenceId, headAfterCommit } = await verifyStep3ToolchainAndCommit(
      app,
      repoDir,
      (mode) => {
        typecheckMode = mode;
      },
    );
    await verifySteps4To6(app, repoDir, committedEvidenceId, headAfterCommit);
  }, 60_000);
});
