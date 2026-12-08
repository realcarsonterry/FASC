import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTsDepcruiseCheckProvider,
  createTsExternalLintCheckProvider,
} from "../../../src/languages/typescript/public.js";
import type { TsExternalProcessRunner } from "../../../src/languages/typescript/public.js";
import type { ProcessExecutionOutput } from "../../../src/platform/process/types.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeTsUnit(): ProjectUnitDescriptor {
  const idRes = formatProjectUnitId({ languageId: TYPESCRIPT_LANGUAGE_ID, rootPath: "." });
  if (!idRes.ok) throw new Error(idRes.error.message);
  return {
    projectId: idRes.value,
    displayName: "ts-test",
    language: TYPESCRIPT_LANGUAGE_ID,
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
    durationMs: 5,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("languages/typescript/verification external checks", () => {
  it("parses oxlint JSON diagnostics, filters WindowsApps stubs, and drops out-of-workspace paths", async () => {
    const repoDir = makeTempDir("fasc-m25-ts-lint-");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src", "app.ts"), "export const x = 1;\n", "utf8");

    const runner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) {
        if (req.command === "oxlint") {
          return ok(procOk("oxlint 0.16.2\n"));
        }
        return ok(procOk("WindowsApps Microsoft Store stub"));
      }
      return ok(
        procOk(
          JSON.stringify({
            diagnostics: [
              {
                code: "no-console",
                severity: "warning",
                message: "Unexpected console statement.",
                filename: "src/app.ts",
                labels: [{ span: { line: 12, column: 4 } }],
              },
              {
                code: "leak-test",
                severity: "error",
                message: "Outside file",
                filename: path.join(os.tmpdir(), "outside-host-file.ts"),
                labels: [{ span: { line: 1, column: 1 } }],
              },
            ],
          }),
        ),
      );
    });

    const provider = createTsExternalLintCheckProvider({ processRunner: runner });
    const unit = makeTsUnit();
    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(probe.available).toBe(true);
    expect(probe.toolId).toBe("oxlint");
    expect(probe.version).toBe("0.16.2");

    const target = createWorkspacePath("src/app.ts");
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
      expect(res.value.tool).toBe("oxlint");
      expect(res.value.diagnostics).toHaveLength(1);
      expect(res.value.diagnostics[0]?.file).toBe("src/app.ts");
      expect(res.value.diagnostics[0]?.line).toBe(12);
      expect(res.value.limitations.some((l) => l.includes("outside workspace boundary"))).toBe(true);
    }
  });

  it("falls back to biome, rejects WindowsApps stub, and gracefully degrades on malformed JSON or timeout", async () => {
    const repoDir = makeTempDir("fasc-m25-ts-biome-");
    const runner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.command === "oxlint") {
        return ok(procOk("Install from Microsoft Store (WindowsApps)"));
      }
      if (req.command === "biome" && req.args.includes("--version")) {
        return ok(procOk("Version: 1.9.4"));
      }
      return ok(procOk("{not-valid-json"));
    });

    const provider = createTsExternalLintCheckProvider({ processRunner: runner });
    const unit = makeTsUnit();
    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(probe.available).toBe(true);
    expect(probe.toolId).toBe("biome");

    const malformed = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 5_000,
    });
    expect(malformed.ok).toBe(true);
    if (malformed.ok) {
      expect(malformed.value.diagnostics).toEqual([]);
      expect(malformed.value.limitations.some((l) => l.includes("malformed"))).toBe(true);
    }

    const timeoutRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("0.16.0"));
      return ok(procOk("", { timedOut: true, terminationReason: "timed_out", durationMs: 5000 }));
    });
    const timeoutRes = await createTsExternalLintCheckProvider({ processRunner: timeoutRunner }).runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 5_000,
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.error.code).toBe("EXTERNAL_CHECK_FAILED");
    }
  });

  it("refuses to spawn depcruise for .dependency-cruiser.cjs without authorization (0 spawns), and executes when authorized", async () => {
    const repoDir = makeTempDir("fasc-m25-depcruise-cjs-");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, ".dependency-cruiser.cjs"), "module.exports = {};\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "a.ts"), "export const a = 1;\n", "utf8");

    const runner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("16.10.0\n"));
      return ok(
        procOk(
          JSON.stringify({
            summary: {
              violations: [
                {
                  from: "src/a.ts",
                  to: "src/b.ts",
                  rule: { name: "no-layer-skip", severity: "error" },
                },
              ],
            },
          }),
        ),
      );
    });

    const provider = createTsDepcruiseCheckProvider({ processRunner: runner });
    const unit = makeTsUnit();

    // Unauthorized runCheck MUST NOT spawn ANY process!
    const denied = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("EXECUTABLE_CONFIG_AUTH_REQUIRED");
    }
    expect(runner).toHaveBeenCalledTimes(0);

    // Probe reports requiresExecutableConfigAuth: true
    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(probe.available).toBe(true);
    expect(probe.requiresExecutableConfigAuth).toBe(true);
    expect(probe.trustLevel).toBe("executable_repo_config");

    // Authorized runCheck executes with --no-cache and intercepts violation
    const allowed = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: true,
      timeoutMs: 10_000,
    });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.value.diagnostics).toHaveLength(1);
      expect(allowed.value.diagnostics[0]?.ruleId).toBe("no-layer-skip");
      expect(allowed.value.diagnostics[0]?.category).toBe("architecture_rule");
    }
    const checkCall = runner.mock.calls.find((call) => call[0].args.includes("--output-type"));
    expect(checkCall?.[0].args).toContain("--no-cache");
  });

  it("executes .dependency-cruiser.json directly without executable config auth and skips when no config exists", async () => {
    const emptyRepo = makeTempDir("fasc-m25-depcruise-none-");
    const spyRunner = vi.fn<TsExternalProcessRunner>(async () => err({ code: "SPAWN_FAILED", message: "no" }));
    const emptyProbe = await createTsDepcruiseCheckProvider({ processRunner: spyRunner }).probe({
      workspaceRootAbs: emptyRepo,
      projectRootAbs: emptyRepo,
      projectUnit: makeTsUnit(),
    });
    expect(emptyProbe.available).toBe(false);
    expect(spyRunner).toHaveBeenCalledTimes(0);

    const jsonRepo = makeTempDir("fasc-m25-depcruise-json-");
    fs.mkdirSync(path.join(jsonRepo, "src"), { recursive: true });
    fs.writeFileSync(path.join(jsonRepo, ".dependency-cruiser.json"), '{"forbidden":[]}\n', "utf8");
    const okRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("16.10.0"));
      return ok(procOk(JSON.stringify({ summary: { violations: [] } })));
    });
    const provider = createTsDepcruiseCheckProvider({ processRunner: okRunner });
    const probe = await provider.probe({
      workspaceRootAbs: jsonRepo,
      projectRootAbs: jsonRepo,
      projectUnit: makeTsUnit(),
    });
    expect(probe.available).toBe(true);
    expect(probe.requiresExecutableConfigAuth).toBe(false);
    expect(probe.trustLevel).toBe("static_binary_data_config");

    const runRes = await provider.runCheck({
      workspaceRootAbs: jsonRepo,
      projectRootAbs: jsonRepo,
      projectUnit: makeTsUnit(),
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(runRes.ok).toBe(true);
    if (runRes.ok) {
      expect(runRes.value.diagnostics).toEqual([]);
    }
  });
});
