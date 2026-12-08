import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApplication } from "../../../src/composition/createApplication.js";
import {
  createTypeScriptProjectDetector,
  createTypeScriptStaticAnalysisProvider,
} from "../../../src/languages/typescript/public.js";
import {
  applyTransformPlan,
  planMoveSymbol,
  planRenameSymbol,
} from "../../../src/languages/typescript/transforms/planApplier.js";
import { openAnalysisSession } from "../../../src/modules/analysis/public.js";
import { createSandboxManager } from "../../../src/modules/sandbox/public.js";
import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  runVerificationPipeline,
} from "../../../src/modules/verification/public.js";
import type { VerificationPolicy } from "../../../src/modules/verification/public.js";
import { inspectWorkspace } from "../../../src/modules/workspace/public.js";
import { runProcess } from "../../../src/platform/process/runProcess.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";
import { createInMemoryEvidenceStore } from "../../../src/workflows/evidence/index.js";
import { executeSafeRefactorStep } from "../../../src/workflows/execute-safe-step/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({
    command: "git",
    args,
    cwd,
    envOverrides: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });
  if (!result.ok || result.value.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.ok ? result.value.stderr : result.error.message}`,
    );
  }
  return result.value.stdout.trim();
}

function mustPath(raw: string) {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid path: ${raw}`);
  }
  return parsed.value;
}

const STATIC_GATES_ONLY_POLICY: VerificationPolicy = {
  ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
  gates: {
    ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
    project_tests: { enabled: false, required: false },
  },
};

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M11 real-world E2E hardening (Unicode/spaces + CRLF + node-path-readonly + explicit-install auth)", () => {
  it("moves symbol cleanly in a repo with Chinese/space paths and CRLF line endings while preserving CRLF", async () => {
    const outer = createTempDir("refact-m11-中文 空间-");
    const repoDir = path.join(outer, "测试 仓库");
    const managedTempRoot = path.join(outer, "fasc-root");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.mkdirSync(managedTempRoot, { recursive: true });

    await runGit(repoDir, ["init", "-b", "main"]);
    await runGit(repoDir, ["config", "user.name", "Refact Test"]);
    await runGit(repoDir, ["config", "user.email", "refact-test@example.com"]);
    await runGit(repoDir, ["config", "core.autocrlf", "false"]);
    await runGit(repoDir, ["config", "commit.gpgsign", "true"]);
    await runGit(repoDir, ["config", "gpg.program", "nonexistent-gpg-binary"]);

    const tsconfig = JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    );
    const sourceCrlf = [
      "export function formatGreeting(name: string): string {",
      '  return `Hello, ${name}!`;',
      "}",
      "",
      "export function greetUser(name: string): string {",
      "  return formatGreeting(name);",
      "}",
      "",
    ].join("\r\n");
    const targetExistingCrlf = [
      "export function existingHelper(x: number): number {",
      "  return x + 1;",
      "}",
      "",
    ].join("\r\n");
    const indexCrlf = [
      'export { formatGreeting, greetUser } from "./service.js";',
      'export { existingHelper } from "./helpers.js";',
      "",
    ].join("\r\n");

    fs.writeFileSync(path.join(repoDir, "tsconfig.json"), tsconfig, "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "service.ts"), sourceCrlf, "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "helpers.ts"), targetExistingCrlf, "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "index.ts"), indexCrlf, "utf8");

    await runGit(repoDir, ["add", "tsconfig.json", "src/service.ts", "src/helpers.ts", "src/index.ts"]);
    await runGit(repoDir, ["-c", "commit.gpgsign=false", "commit", "--no-verify", "-m", "chore: init"]);

    const app = createApplication({ sandboxOptions: { managedTempRoot } });
    const outcome = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "moveSymbol",
        symbolId: "sym:v1|src/service.ts|function|formatGreeting",
        targetFile: "src/helpers.ts",
        preserveReExport: true,
      },
      verificationPolicy: STATIC_GATES_ONLY_POLICY,
      publicApiEntryFiles: [mustPath("src/index.ts")],
    });

    expect(outcome.status).toBe("committed");

    const updatedService = fs.readFileSync(path.join(repoDir, "src", "service.ts"), "utf8");
    const updatedHelpers = fs.readFileSync(path.join(repoDir, "src", "helpers.ts"), "utf8");
    // Both existing modified files strictly preserve CRLF line endings
    expect(updatedService).toContain("\r\n");
    expect(updatedService.replaceAll("\r\n", "")).not.toContain("\n");
    expect(updatedHelpers).toContain("\r\n");
    expect(updatedHelpers.replaceAll("\r\n", "")).not.toContain("\n");
    expect(updatedHelpers).toContain("formatGreeting");
  }, 30_000);

  it("supports node-path-readonly with fake-pkg + tsconfig extends (0 TS2307, catches TS2345 rollback, zero writes, zero path leaks) and blocks unauthorized explicit-install", async () => {
    const outer = createTempDir("refact-m11-deps-");
    const repoDir = path.join(outer, "app-repo");
    const managedTempRoot = path.join(outer, "fasc-root");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "node_modules", "fake-base"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "node_modules", "fake-pkg"), { recursive: true });
    fs.mkdirSync(managedTempRoot, { recursive: true });

    await runGit(repoDir, ["init", "-b", "main"]);
    await runGit(repoDir, ["config", "user.name", "Refact Test"]);
    await runGit(repoDir, ["config", "user.email", "refact-test@example.com"]);
    await runGit(repoDir, ["config", "core.autocrlf", "false"]);

    fs.writeFileSync(path.join(repoDir, ".gitignore"), "node_modules/\n", "utf8");
    fs.writeFileSync(
      path.join(repoDir, "node_modules", "fake-base", "tsconfig.base.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repoDir, "node_modules", "fake-pkg", "package.json"),
      JSON.stringify({ name: "fake-pkg", version: "1.0.0", types: "index.d.ts" }),
      "utf8",
    );
    const fakePkgDts = "export declare function formatTag(label: string): string;\n";
    const fakePkgDtsPath = path.join(repoDir, "node_modules", "fake-pkg", "index.d.ts");
    fs.writeFileSync(fakePkgDtsPath, fakePkgDts, "utf8");

    fs.writeFileSync(
      path.join(repoDir, "tsconfig.json"),
      JSON.stringify({
        extends: "fake-base/tsconfig.base.json",
        include: ["src/**/*.ts"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repoDir, "src", "service.ts"),
      [
        'import { formatTag } from "fake-pkg";',
        "export function makeBadge(name: string): string {",
        "  return formatTag(name);",
        "}",
        "export function render(name: string): string {",
        "  return makeBadge(name);",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(repoDir, "src", "index.ts"),
      'export { makeBadge, render } from "./service.js";\n',
      "utf8",
    );

    await runGit(repoDir, ["add", ".gitignore", "tsconfig.json", "src/service.ts", "src/index.ts"]);
    await runGit(repoDir, ["commit", "--no-verify", "-m", "chore: init with fake-pkg"]);

    const app = createApplication({ sandboxOptions: { managedTempRoot } });

    // 1. Unauthorized explicit-install fails closed with EXECUTION_AUTHORIZATION_REQUIRED
    const unauthInstall = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "moveSymbol",
        symbolId: "sym:v1|src/service.ts|function|makeBadge",
        targetFile: "src/badge.ts",
      },
      dependencyStrategy: {
        kind: "explicit-install",
        packageManager: "npm",
      },
      verificationPolicy: STATIC_GATES_ONLY_POLICY,
      publicApiEntryFiles: [mustPath("src/index.ts")],
    });
    expect(unauthInstall.status).toBe("blocked");
    if (unauthInstall.status === "blocked") {
      expect(unauthInstall.reason.code).toBe("EXECUTION_AUTHORIZATION_REQUIRED");
    }

    // 2. node-path-readonly commits moveSymbol cleanly in worktree without node_modules (0 TS2307!)
    const committed = await app.executeSafeRefactorStep({
      targetPath: repoDir,
      transform: {
        kind: "moveSymbol",
        symbolId: "sym:v1|src/service.ts|function|makeBadge",
        targetFile: "src/badge.ts",
        preserveReExport: true,
      },
      dependencyStrategy: { kind: "node-path-readonly" },
      verificationPolicy: STATIC_GATES_ONLY_POLICY,
      publicApiEntryFiles: [mustPath("src/index.ts")],
    });

    expect(committed.status).toBe("committed");
    if (committed.status === "committed") {
      const tcGate = committed.gateReport.gates.find((g) => g.gateId === "typecheck");
      expect(tcGate?.status).toBe("passed");
      if (tcGate?.details.kind === "typecheck") {
        expect(tcGate.details.candidateErrorCount).toBe(0);
        expect(tcGate.details.newErrorCount).toBe(0);
      }
      // Evidence & outcome must never leak host repo or node_modules absolute paths
      const serializedOutcome = JSON.stringify(committed);
      expect(serializedOutcome).not.toContain(repoDir);
      expect(serializedOutcome).not.toContain(managedTempRoot);
      const evidence = await app.getEvidence({ evidenceId: committed.evidenceId });
      expect(evidence.ok).toBe(true);
      if (evidence.ok) {
        const serializedEvidence = JSON.stringify(evidence.value);
        expect(serializedEvidence).not.toContain(repoDir);
        expect(serializedEvidence).not.toContain(managedTempRoot);
      }
    }

    // Main repo node_modules untouched (zero writes)
    expect(fs.readFileSync(fakePkgDtsPath, "utf8")).toBe(fakePkgDts);

    // 3. Introducing a real TS2345 type error in node-path-readonly worktree is caught and rolled back cleanly
    const headBeforeBad = await runGit(repoDir, ["rev-parse", "HEAD"]);
    const evidenceStore = createInMemoryEvidenceStore();
    const tsDetector = createTypeScriptProjectDetector();
    const tsProvider = createTypeScriptStaticAnalysisProvider();
    const rolledBack = await executeSafeRefactorStep(
      {
        inspectWorkspace: (input) => inspectWorkspace({ ...input, projectDetectors: [tsDetector] }),
        openAnalysisSession: (input) =>
          openAnalysisSession({
            workspaceRootAbs: input.targetPath,
            projectUnit: input.projectUnit,
            provider: tsProvider,
            ...(input.readonlyDependencyLookupRoots !== undefined
              ? { readonlyDependencyLookupRoots: input.readonlyDependencyLookupRoots }
              : {}),
          }),
        planMoveSymbol,
        planRenameSymbol,
        applyTransformPlan: (applyInput) => {
          const applied = applyTransformPlan(applyInput);
          if (applied.ok) {
            const targetAbs = path.join(applyInput.workspaceRoot, "src", "badge2.ts");
            const text = fs.readFileSync(targetAbs, "utf8");
            fs.writeFileSync(targetAbs, text.replace("formatTag(name)", "formatTag(123)"), "utf8");
          }
          return applied;
        },
        sandboxManager: createSandboxManager({ managedTempRoot }),
        runVerificationPipeline,
        evidenceStore,
      },
      {
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|src/badge.ts|function|makeBadge",
          targetFile: "src/badge2.ts",
          preserveReExport: true,
        },
        dependencyStrategy: { kind: "node-path-readonly" },
        verificationPolicy: STATIC_GATES_ONLY_POLICY,
        publicApiEntryFiles: [mustPath("src/index.ts")],
      },
    );

    expect(rolledBack.status).toBe("rolled_back");
    if (rolledBack.status === "rolled_back") {
      expect(rolledBack.reason.code).toBe("VERIFICATION_BLOCKED");
      const tcGate = rolledBack.gateReport?.gates.find((g) => g.gateId === "typecheck");
      expect(tcGate?.status).toBe("failed");
      if (tcGate?.details.kind === "typecheck") {
        expect(tcGate.details.newErrors.some((d) => d.code === 2345)).toBe(true);
        expect(tcGate.details.newErrors.some((d) => d.code === 2307)).toBe(false);
      }
      const serialized = JSON.stringify(rolledBack);
      expect(serialized).not.toContain(repoDir);
      expect(serialized).not.toContain(managedTempRoot);
    }
    expect(await runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headBeforeBad);
    expect(fs.existsSync(path.join(repoDir, "src", "badge2.ts"))).toBe(false);
  }, 60_000);
});
