import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpengrepExternalCheckProvider } from "../../../src/integrations/opengrep/public.js";
import type { OpengrepProcessRunner } from "../../../src/integrations/opengrep/public.js";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import type { ProcessExecutionOutput } from "../../../src/platform/process/types.js";
import { createLanguageId, formatProjectUnitId } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeUnit(): ProjectUnitDescriptor {
  const lang = createLanguageId("typescript");
  if (!lang.ok) throw new Error(lang.error.message);
  const idRes = formatProjectUnitId({ languageId: lang.value, rootPath: "." });
  if (!idRes.ok) throw new Error(idRes.error.message);
  return {
    projectId: idRes.value,
    displayName: "sec-test",
    language: lang.value,
    ecosystem: "node",
    rootPath: ".",
    manifestPath: null,
    configFiles: [],
    sourceRoots: [],
    graphGranularity: "file",
  };
}

function procOk(stdout: string, overrides: Partial<ProcessExecutionOutput> = {}): ProcessExecutionOutput {
  return {
    exitCode: 0,
    signal: null,
    stdout,
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    outputTruncated: false,
    timedOut: false,
    aborted: false,
    terminationReason: "completed",
    durationMs: 7,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("integrations/opengrep offline security check", () => {
  it("never spawns or fetches cloud rules when no local rules exist", async () => {
    const repoDir = makeTempDir("fasc-m25-opengrep-none-");
    const runner = vi.fn<OpengrepProcessRunner>(async () => ok(procOk("1.0.0")));
    const provider = createOpengrepExternalCheckProvider({ processRunner: runner });

    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: makeUnit(),
    });
    expect(probe.available).toBe(false);
    expect(probe.detail).toContain("cloud rule fetching is disabled");
    expect(runner).toHaveBeenCalledTimes(0);
  });

  it("prefers opengrep, falls back to semgrep with --json --metrics=off, and drops out-of-workspace findings", async () => {
    const repoDir = makeTempDir("fasc-m25-opengrep-ok-");
    fs.mkdirSync(path.join(repoDir, ".opengrep"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, ".opengrep", "rules.yml"), "rules: []\n", "utf8");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "auth.ts"), "export const secret = 1;\n", "utf8");

    const runner = vi.fn<OpengrepProcessRunner>(async (req) => {
      if (req.command === "opengrep") {
        return err({ code: "SPAWN_FAILED", message: "ENOENT", systemCode: "ENOENT" });
      }
      if (req.command === "semgrep" && req.args.includes("--version")) {
        return ok(procOk("1.102.0"));
      }
      return ok(
        procOk(
          JSON.stringify({
            results: [
              {
                check_id: "local.no-eval",
                path: "src/auth.ts",
                start: { line: 8, col: 2 },
                extra: { message: "Avoid dynamic eval()", severity: "ERROR" },
              },
              {
                check_id: "local.outside",
                path: path.join(os.tmpdir(), "host-secret.ts"),
                start: { line: 1, col: 1 },
                extra: { message: "Should be dropped", severity: "WARNING" },
              },
            ],
          }),
        ),
      );
    });

    const provider = createOpengrepExternalCheckProvider({ processRunner: runner });
    const unit = makeUnit();
    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(probe.available).toBe(true);
    expect(probe.toolId).toBe("semgrep");

    const target = createWorkspacePath("src/auth.ts");
    if (!target.ok) throw new Error(target.error.message);
    const res = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: [target.value],
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.tool).toBe("semgrep");
      expect(res.value.category).toBe("security");
      expect(res.value.diagnostics).toHaveLength(1);
      expect(res.value.diagnostics[0]?.ruleId).toBe("local.no-eval");
      expect(res.value.diagnostics[0]?.file).toBe("src/auth.ts");
      expect(res.value.limitations.some((l) => l.includes("outside workspace boundary"))).toBe(true);
    }

    const scanCall = runner.mock.calls.find((c) => c[0].args[0] === "scan");
    expect(scanCall?.[0].args).toContain("--json");
    expect(scanCall?.[0].args).toContain("--metrics=off");
    expect(scanCall?.[0].args).not.toContain("auto");
    expect(scanCall?.[0].envOverrides?.["XDG_CACHE_HOME"]).toContain(os.tmpdir());
  });

  it("handles malformed/non-object JSON, severity levels, truncation, empty targetFiles, and missing binaries honestly", async () => {
    const repoDir = makeTempDir("fasc-m27-opengrep-edge-");
    const customRule = path.join(repoDir, "custom-rules.yml");
    fs.writeFileSync(customRule, "rules: []\n", "utf8");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "app.ts"), "export const x = 1;\n", "utf8");
    const unit = makeUnit();

    // 1. Missing binaries when local rules exist
    const missingRunner = vi.fn<OpengrepProcessRunner>(async () =>
      err({ code: "SPAWN_FAILED", message: "ENOENT", systemCode: "ENOENT" }),
    );
    const missingProvider = createOpengrepExternalCheckProvider({
      processRunner: missingRunner,
      rulesPaths: ["custom-rules.yml"],
    });
    const probeMissing = await missingProvider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(probeMissing.available).toBe(false);
    expect(probeMissing.detectedConfigPath).toBe("custom-rules.yml");
    const runMissing = await missingProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(runMissing.ok).toBe(false);
    if (!runMissing.ok) expect(runMissing.error.code).toBe("TOOLCHAIN_UNAVAILABLE");

    // 2. Empty targetFiles fast-path skips scan subprocess
    const fastRunner = vi.fn<OpengrepProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("1.5.0"));
      throw new Error("scan must not be spawned for empty targetFiles");
    });
    const fastProvider = createOpengrepExternalCheckProvider({
      processRunner: fastRunner,
      rulesPaths: [customRule],
    });
    const emptyRes = await fastProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: [],
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(emptyRes.ok).toBe(true);
    if (emptyRes.ok) expect(emptyRes.value.diagnostics).toEqual([]);

    // 3. Malformed JSON + non-object root + INFO/WARNING/default severity + output truncation
    const responses = [
      procOk("{not-valid-json"),
      procOk("[]"),
      procOk(
        JSON.stringify({
          results: [
            null,
            { path: "" },
            {
              check_id: "sec.info-rule",
              path: "src/app.ts",
              start: { line: 1 },
              extra: { severity: "INFO", message: "Info notice" },
            },
            {
              path: "src/app.ts",
              extra: {},
            },
          ],
        }),
        { outputTruncated: true },
      ),
    ];
    let scanIndex = 0;
    const edgeRunner = vi.fn<OpengrepProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("1.5.0"));
      const next = responses[scanIndex++];
      if (next === undefined) {
        return err({ code: "SPAWN_FAILED", message: "scanner crashed" });
      }
      return ok(next);
    });
    const edgeProvider = createOpengrepExternalCheckProvider({
      processRunner: edgeRunner,
      rulesPaths: [customRule],
    });

    const malformed = await edgeProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(malformed.ok).toBe(true);
    if (malformed.ok) {
      expect(malformed.value.limitations.some((l) => l.includes("malformed JSON"))).toBe(true);
    }

    const nonObj = await edgeProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(nonObj.ok).toBe(true);
    if (nonObj.ok) {
      expect(nonObj.value.limitations.some((l) => l.includes("not an object"))).toBe(true);
    }

    const parsed = await edgeProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.diagnostics).toHaveLength(2);
      expect(parsed.value.diagnostics[0]?.severity).toBe("info");
      expect(parsed.value.diagnostics[1]?.severity).toBe("warning");
      expect(parsed.value.diagnostics[1]?.ruleId).toBe("security_rule");
      expect(parsed.value.truncated).toBe(true);
      expect(parsed.value.limitations.some((l) => l.includes("truncated"))).toBe(true);
    }

    const failed = await edgeProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe("EXTERNAL_CHECK_FAILED");
  });
});
