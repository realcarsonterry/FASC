import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/adapters/cli/runCli.js";
import { createMcpServerInstance } from "../../../src/adapters/mcp/index.js";
import { createApplication } from "../../../src/composition/createApplication.js";
import type { Application } from "../../../src/composition/createApplication.js";
import { createGoLanguageAdapter } from "../../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../../src/languages/go/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../../src/modules/verification/public.js";
import { computeContentFingerprint } from "../../../src/platform/fs/atomicWrite.js";
import { err, ok } from "../../../src/shared/result.js";

const TIER0_ONLY_VERIFICATION_POLICY = {
  ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
  gates: {
    ...DEFAULT_REFACTOR_VERIFICATION_POLICY.gates,
    typecheck: { enabled: false, required: false },
    external_checks: { enabled: false, required: false },
  },
};

function createRecordingGoRunner(options?: {
  readonly allowVersionProbe?: boolean;
  readonly allowVetSuccess?: boolean;
}) {
  const calls: string[] = [];
  const runner: GoProcessRunner = async (req) => {
    const cmd = `${req.command} ${req.args.join(" ")}`.trim();
    calls.push(cmd);
    if (options?.allowVersionProbe === true && req.args.length === 1 && req.args[0] === "version") {
      return ok({
        exitCode: 0,
        signal: null,
        stdout: "go version go1.22.0 linux/amd64\n",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        terminationReason: "completed",
        durationMs: 1,
      });
    }
    if (options?.allowVetSuccess === true && req.args[0] === "vet") {
      return ok({
        exitCode: 0,
        signal: null,
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        terminationReason: "completed",
        durationMs: 1,
      });
    }
    return err({ code: "SPAWN_FAILED", message: "simulated absent external binary" });
  };
  return { calls, runner };
}

function nonProbeCalls(calls: readonly string[]): readonly string[] {
  return calls.filter((cmd) => !cmd.endsWith("version"));
}

const tempDirs: string[] = [];

function createTempGoGitRepo(files: Record<string, string>): {
  readonly repoDir: string;
  readonly stateDir: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "fasc-go-move-e2e-"));
  tempDirs.push(baseDir);
  const repoDir = path.join(baseDir, "repo");
  const stateDir = path.join(baseDir, "state");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(repoDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  const git = (args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd: repoDir, stdio: "ignore" });
  };
  git(["init", "-b", "main"]);
  git(["config", "core.autocrlf", "false"]);
  git(["config", "user.name", "Fasc Go Move Test"]);
  git(["config", "user.email", "go-move@fasc.local"]);
  git(["add", "."]);
  git(["commit", "-m", "chore: initial Go repo"]);
  return { repoDir, stateDir };
}

function gitHead(repoDir: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();
}

function listWorktrees(repoDir: string): string[] {
  return execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: repoDir,
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

function hasRealGoBinary(): boolean {
  try {
    execFileSync("go", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function runCliCapture(
  app: Application,
  argv: readonly string[],
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(["node", "fasc", ...argv], app, {
    writeStdout: (chunk: string) => {
      stdout += chunk;
    },
    writeStderr: (chunk: string) => {
      stderr += chunk;
    },
  });
  return { exitCode, stdout, stderr };
}

const SAMPLE_GO_REPO: Record<string, string> = {
  "go.mod": "module example.com/billing\n\ngo 1.22\n",
  "internal/billing/engine.go": [
    "// Copyright billing engine",
    "package billing",
    "",
    "import (",
    '\t"errors"',
    '\t"fmt"',
    '\t"strings"',
    ")",
    "",
    "// FormatInvoiceLabel formats an exported invoice label.",
    "func FormatInvoiceLabel(code string, cents int) (string, error) {",
    "\ttrimmed := strings.TrimSpace(code)",
    '\tif trimmed == "" {',
    '\t\treturn "", errors.New("empty code")',
    "\t}",
    '\treturn fmt.Sprintf("%s:%d", strings.ToUpper(trimmed), cents), nil',
    "}",
    "",
    "// ComputeFee computes a simple fee without extra imports.",
    "func ComputeFee(cents int) int {",
    "\tif cents <= 0 {",
    "\t\treturn 0",
    "\t}",
    "\treturn cents / 10",
    "}",
    "",
    "func ValidateCode(code string) error {",
    '\tif strings.TrimSpace(code) == "" {',
    '\t\treturn errors.New("invalid code")',
    "\t}",
    "\treturn nil",
    "}",
    "",
  ].join("\n"),
  "internal/billing/helpers.go": [
    "package billing",
    "",
    "func ScaleAmount(v int) int {",
    "\treturn v * 2",
    "}",
    "",
  ].join("\n"),
  "internal/billing/engine_test.go": [
    "package billing",
    "",
    'import "testing"',
    "",
    "func TestBilling(t *testing.T) {",
    '\tlabel, err := FormatInvoiceLabel(" inv ", 250)',
    "\tif err != nil || label != \"INV:250\" {",
    '\t\tt.Fatalf("unexpected label: %q, %v", label, err)',
    "\t}",
    "\tif got := ComputeFee(200); got != 20 {",
    '\t\tt.Fatalf("expected 20, got %d", got)',
    "\t}",
    "}",
    "",
  ].join("\n"),
  "pkg/other/other.go": "package other\n\nfunc Keep() int { return 1 }\n",
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Go native moveSymbol E2E in real temporary Git worktree transactions", () => {
  it("supports dry-run and same-package exported move into existing file with import add/remove passing PublicApiGate and zero unauthorized spawns", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SAMPLE_GO_REPO);
    const verificationSpy = createRecordingGoRunner();
    const lintSpy = createRecordingGoRunner();
    const deadCodeSpy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          lint: { processRunner: lintSpy.runner },
          deadCode: { processRunner: deadCodeSpy.runner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);
      const engineBefore = fs.readFileSync(path.join(repoDir, "internal/billing/engine.go"), "utf8");

      // 1. Dry-run: read-only, 0 disk changes, 0 spawns
      const dryRun = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        dryRun: true,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|FormatInvoiceLabel",
          targetFile: "internal/billing/helpers.go",
        },
      });
      expect(dryRun.status, JSON.stringify(dryRun)).toBe("dry_run_ready");
      expect(verificationSpy.calls).toHaveLength(0);
      expect(lintSpy.calls).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(fs.readFileSync(path.join(repoDir, "internal/billing/engine.go"), "utf8")).toBe(engineBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      // 2. Real commit moving exported FormatInvoiceLabel into existing helpers.go -> PublicApiGate MUST PASS!
      const committed = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|FormatInvoiceLabel",
          targetFile: "internal/billing/helpers.go",
        },
        commitMessage: "refactor(billing): move FormatInvoiceLabel to helpers.go",
      });
      expect(committed.status, JSON.stringify(committed)).toBe("committed");
      if (committed.status !== "committed") return;
      expect(
        committed.gateReport.gates.some((g) => g.gateId === "public_api" && g.status === "passed"),
      ).toBe(true);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(listWorktrees(repoDir)).toHaveLength(1);
      expect(gitHead(repoDir)).toBe(committed.mergedCommitSha);

      const engineAfter = fs.readFileSync(path.join(repoDir, "internal/billing/engine.go"), "utf8");
      const helpersAfter = fs.readFileSync(path.join(repoDir, "internal/billing/helpers.go"), "utf8");
      expect(engineAfter).toContain("// Copyright billing engine\npackage billing");
      expect(engineAfter).not.toContain("func FormatInvoiceLabel");
      // "fmt" cleaned from engine.go; "errors" and "strings" kept for ValidateCode
      expect(engineAfter).not.toContain('"fmt"');
      expect(engineAfter).toContain('"errors"');
      expect(engineAfter).toContain('"strings"');
      // helpers.go received all three needed imports + doc comment + exported function
      expect(helpersAfter).toContain('"errors"');
      expect(helpersAfter).toContain('"fmt"');
      expect(helpersAfter).toContain('"strings"');
      expect(helpersAfter).toContain("// FormatInvoiceLabel formats an exported invoice label.");
      expect(helpersAfter).toContain("func FormatInvoiceLabel(code string, cents int) (string, error)");
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("supports same-package exported move into a newly created file passing PublicApiGate and real go vet/test", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SAMPLE_GO_REPO);
    const verificationSpy = createRecordingGoRunner();
    const lintSpy = createRecordingGoRunner();
    const deadCodeSpy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          lint: { processRunner: lintSpy.runner },
          deadCode: { processRunner: deadCodeSpy.runner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
        }),
      ],
    });

    try {
      const newFileCommit = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|ComputeFee",
          targetFile: "internal/billing/fees.go",
        },
        commitMessage: "refactor(billing): extract ComputeFee into fees.go",
      });
      expect(newFileCommit.status, JSON.stringify(newFileCommit)).toBe("committed");
      if (newFileCommit.status !== "committed") return;
      expect(
        newFileCommit.gateReport.gates.some((g) => g.gateId === "public_api" && g.status === "passed"),
      ).toBe(true);
      expect(nonProbeCalls(verificationSpy.calls)).toHaveLength(0);
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(fs.readFileSync(path.join(repoDir, "internal/billing/fees.go"), "utf8")).toContain(
        "func ComputeFee(cents int) int",
      );

      if (hasRealGoBinary()) {
        execFileSync("go", ["vet", "./..."], { cwd: repoDir, stdio: "pipe" });
        execFileSync("go", ["test", "-count=1", "./..."], { cwd: repoDir, stdio: "pipe" });
      }
    } finally {
      await app.dispose();
    }
  }, 60_000);

  it("executes Go moveSymbol cleanly through real CLI and MCP entrypoints with zero unauthorized spawns", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SAMPLE_GO_REPO);
    const useRealGo = hasRealGoBinary();
    const verificationSpy = createRecordingGoRunner({ allowVersionProbe: true, allowVetSuccess: true });
    const lintSpy = createRecordingGoRunner();
    const deadCodeSpy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          ...(useRealGo ? {} : { verification: { processRunner: verificationSpy.runner } }),
          lint: { processRunner: lintSpy.runner },
          deadCode: { processRunner: deadCodeSpy.runner },
        }),
      ],
    });

    const mcpHandle = createMcpServerInstance(app, { maxCacheEntries: 8 });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "go-move-e2e-client", version: "1.0.0" });

    try {
      await mcpHandle.server.connect(serverTransport);
      await mcpClient.connect(clientTransport);

      // 1. CLI dry-run (0 spawns)
      const cliDryRun = await runCliCapture(app, [
        "refactor",
        "move",
        repoDir,
        "--symbol",
        "sym:v1|internal/billing/engine.go|function|FormatInvoiceLabel",
        "--to",
        "internal/billing/helpers.go",
        "--dry-run",
        "--json",
      ]);
      expect(cliDryRun.exitCode, `${cliDryRun.stdout}\n${cliDryRun.stderr}`).toBe(0);
      const dryPayload = JSON.parse(cliDryRun.stdout) as { readonly status: string };
      expect(dryPayload.status).toBe("dry_run_ready");

      // 2. CLI without --allow-exec -> rolls back with VERIFICATION_REQUIRES_APPROVAL (0 go-test spawns)
      const cliUnauth = await runCliCapture(app, [
        "refactor",
        "move",
        repoDir,
        "--symbol",
        "sym:v1|internal/billing/engine.go|function|FormatInvoiceLabel",
        "--to",
        "internal/billing/helpers.go",
        "--json",
      ]);
      expect(cliUnauth.exitCode).toBe(1);
      const unauthPayload = JSON.parse(cliUnauth.stdout) as {
        readonly status: string;
        readonly reason?: { readonly code: string };
      };
      expect(unauthPayload.status).toBe("rolled_back");
      expect(unauthPayload.reason?.code).toBe("VERIFICATION_REQUIRES_APPROVAL");

      // 3. MCP dry-run (0 spawns)
      const mcpDryResult = await mcpClient.callTool({
        name: "apply_safe_refactor_step",
        arguments: {
          workspacePath: repoDir,
          operation: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|ComputeFee",
          targetFile: "internal/billing/fees.go",
          dryRun: true,
        },
      });
      expect(mcpDryResult.isError).not.toBe(true);
      const mcpDryText = (mcpDryResult.content as { type: string; text?: string }[]).find(
        (c) => c.type === "text",
      );
      const mcpDryPayload = JSON.parse(mcpDryText?.text ?? "{}") as { readonly status: string };
      expect(mcpDryPayload.status).toBe("dry_run_ready");

      // 4. Real CLI & MCP commits with explicit execution authorization when Go toolchain is installed
      if (useRealGo) {
        const passEnvArgs =
          process.env.LOCALAPPDATA !== undefined ? ["--pass-env", "LOCALAPPDATA"] : [];
        const cliCommit = await runCliCapture(app, [
          "refactor",
          "move",
          repoDir,
          "--symbol",
          "sym:v1|internal/billing/engine.go|function|FormatInvoiceLabel",
          "--to",
          "internal/billing/helpers.go",
          ...passEnvArgs,
          "--allow-exec",
          "--json",
        ]);
        expect(cliCommit.exitCode, `${cliCommit.stdout}\n${cliCommit.stderr}`).toBe(0);
        const cliPayload = JSON.parse(cliCommit.stdout) as { readonly status: string };
        expect(cliPayload.status).toBe("committed");
        expect(fs.readFileSync(path.join(repoDir, "internal/billing/helpers.go"), "utf8")).toContain(
          "func FormatInvoiceLabel(",
        );

        const mcpResult = await mcpClient.callTool({
          name: "apply_safe_refactor_step",
          arguments: {
            workspacePath: repoDir,
            operation: "moveSymbol",
            symbolId: "sym:v1|internal/billing/engine.go|function|ComputeFee",
            targetFile: "internal/billing/fees.go",
            ...(process.env.LOCALAPPDATA !== undefined ? { passEnv: ["LOCALAPPDATA"] } : {}),
            allowProjectTestExecution: true,
          },
        });
        expect(mcpResult.isError).not.toBe(true);
        const textBlock = (mcpResult.content as { type: string; text?: string }[]).find(
          (c) => c.type === "text",
        );
        const mcpPayload = JSON.parse(textBlock?.text ?? "{}") as { readonly status: string };
        expect(mcpPayload.status, textBlock?.text ?? "").toBe("committed");
        expect(fs.readFileSync(path.join(repoDir, "internal/billing/fees.go"), "utf8")).toContain(
          "func ComputeFee(cents int) int",
        );
      }

      // Zero unauthorized external linter / deadcode spawns
      expect(verificationSpy.calls.filter((cmd) => cmd.includes("test"))).toHaveLength(0);
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await mcpClient.close();
      await mcpHandle.shutdown();
      await app.dispose();
    }
  }, 90_000);

  it("blocks cross-package move, build-tag mismatch, target conflict, and init() risk before creating any worktree", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo({
      ...SAMPLE_GO_REPO,
      "internal/billing/linux_only.go": "//go:build linux\n\npackage billing\n\nfunc LinuxOnly() int { return 1 }\n",
      "internal/billing/dup.go": "package billing\n\nfunc ComputeFee(x int) int { return x }\n",
      "pkg/hasinit/a.go": "package hasinit\n\nfunc Helper() int { return 1 }\n",
      "pkg/hasinit/b.go": "package hasinit\n\nfunc init() {}\n",
    });
    const spy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: spy.runner },
          lint: { processRunner: spy.runner },
          deadCode: { processRunner: spy.runner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);

      // Cross-package
      const crossPkg = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|ComputeFee",
          targetFile: "pkg/other/fees.go",
        },
      });
      expect(crossPkg.status).toBe("blocked");
      if (crossPkg.status === "blocked") expect(crossPkg.reason.code).toBe("INVALID_TARGET_PATH");

      // Build-tag mismatch
      const buildMismatch = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|ComputeFee",
          targetFile: "internal/billing/linux_only.go",
        },
      });
      expect(buildMismatch.status).toBe("blocked");
      if (buildMismatch.status === "blocked") {
        expect(buildMismatch.reason.code).toBe("POSITION_SENSITIVE_SEMANTICS_BLOCKED");
      }

      // Target symbol conflict
      const conflict = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|ComputeFee",
          targetFile: "internal/billing/dup.go",
        },
      });
      expect(conflict.status).toBe("blocked");
      if (conflict.status === "blocked") expect(conflict.reason.code).toBe("TARGET_SYMBOL_CONFLICT");

      // init() initialization order risk
      const initRisk = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|pkg/hasinit/a.go|function|Helper",
          targetFile: "pkg/hasinit/c.go",
        },
      });
      expect(initRisk.status).toBe("blocked");
      if (initRisk.status === "blocked") {
        expect(initRisk.reason.code).toBe("TOP_LEVEL_SIDE_EFFECT_BLOCKED");
      }

      expect(spy.calls).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await app.dispose();
    }
  }, 45_000);

  it("rolls back cleanly when PublicApiGate detects signature breakage or unauthorized project_tests blocks commit", async () => {
    const { repoDir, stateDir } = createTempGoGitRepo(SAMPLE_GO_REPO);
    const verificationSpy = createRecordingGoRunner({ allowVersionProbe: true });
    const lintSpy = createRecordingGoRunner();
    const deadCodeSpy = createRecordingGoRunner();

    const app = createApplication({
      storageMode: "file",
      stateRoot: stateDir,
      languageAdapters: [
        createGoLanguageAdapter({
          verification: { processRunner: verificationSpy.runner },
          lint: { processRunner: lintSpy.runner },
          deadCode: { processRunner: deadCodeSpy.runner },
          buildConditions: { goos: "linux", goarch: "amd64", cgoEnabled: false },
        }),
      ],
    });

    try {
      const headBefore = gitHead(repoDir);
      const enginePath = path.join(repoDir, "internal/billing/engine.go");
      const engineBefore = fs.readFileSync(enginePath, "utf8");
      const engineHashBefore = computeContentFingerprint(engineBefore);

      // 1. Breaking exported Go function signature via verifiedPatch is caught by PublicApiGate & rolled back
      const brokenPatch = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: TIER0_ONLY_VERIFICATION_POLICY,
        transform: {
          kind: "verifiedPatch",
          mode: "refactor",
          intent: "split_module",
          operations: [
            {
              kind: "replace_full",
              path: "internal/billing/engine.go",
              expectedBeforeFingerprint: engineHashBefore,
              content: engineBefore.replace(
                "func ComputeFee(cents int) int {",
                "func ComputeFee(cents int64) int64 {",
              ),
            },
          ],
        },
      });
      expect(brokenPatch.status, JSON.stringify(brokenPatch)).toBe("rolled_back");
      if (brokenPatch.status === "rolled_back") {
        expect(
          brokenPatch.gateReport?.gates.some((g) => g.gateId === "public_api" && g.status === "failed"),
        ).toBe(true);
      }
      expect(computeContentFingerprint(fs.readFileSync(enginePath, "utf8"))).toBe(engineHashBefore);

      // 2. Unauthorized project_tests during moveSymbol -> needs_approval -> rolled_back with 0 go-test spawns
      const unauthTest = await app.executeSafeRefactorStep({
        targetPath: repoDir,
        verificationPolicy: {
          ...TIER0_ONLY_VERIFICATION_POLICY,
          gates: {
            ...TIER0_ONLY_VERIFICATION_POLICY.gates,
            project_tests: { enabled: true, required: true },
          },
        },
        transform: {
          kind: "moveSymbol",
          symbolId: "sym:v1|internal/billing/engine.go|function|ComputeFee",
          targetFile: "internal/billing/fees.go",
        },
      });
      expect(unauthTest.status, JSON.stringify(unauthTest)).toBe("rolled_back");
      if (unauthTest.status === "rolled_back") {
        expect(
          unauthTest.gateReport?.gates.some(
            (g) => g.gateId === "project_tests" && g.status === "needs_approval",
          ),
        ).toBe(true);
      }
      expect(verificationSpy.calls.filter((cmd) => cmd.includes("test"))).toHaveLength(0);
      expect(nonProbeCalls(lintSpy.calls)).toHaveLength(0);
      expect(deadCodeSpy.calls).toHaveLength(0);
      expect(gitHead(repoDir)).toBe(headBefore);
      expect(fs.existsSync(path.join(repoDir, "internal/billing/fees.go"))).toBe(false);
      expect(listWorktrees(repoDir)).toHaveLength(1);
    } finally {
      await app.dispose();
    }
  }, 45_000);
});
