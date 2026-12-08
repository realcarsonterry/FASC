import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTsDeadCodeProvider,
} from "../../../src/languages/typescript/public.js";
import type { TsExternalProcessRunner } from "../../../src/languages/typescript/public.js";
import type { ProcessExecutionOutput } from "../../../src/platform/process/types.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";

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
    displayName: "ts-deadcode-test",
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

describe("languages/typescript/verification tsDeadCodeProvider (knip)", () => {
  it("prefers local node_modules knip, handles exitCode=1 JSON findings, and drops out-of-workspace paths", async () => {
    const repoDir = makeTempDir("fasc-m26-knip-ok-");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "node_modules", "knip", "bin"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "node_modules", "knip", "bin", "knip.js"), "// mock\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "orphan.ts"), "export const x = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "service.ts"), "export const unused = 2;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "package.json"), '{"name":"demo"}\n', "utf8");

    const hostLeakPath = path.join(os.tmpdir(), "host-secret-outside.ts");
    const runner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) {
        return ok(procOk("5.42.1\n"));
      }
      return ok(
        procOk(
          JSON.stringify({
            files: ["src/orphan.ts", hostLeakPath],
            issues: [
              {
                file: "src/service.ts",
                exports: [{ name: "unusedHelper", line: 12, col: 14 }],
                types: [{ name: "OldDto", line: 3, col: 1 }],
                classMembers: { Service: [{ name: "deadMethod", line: 22 }] },
              },
              {
                file: "package.json",
                dependencies: [{ name: "left-pad", line: 8 }],
              },
              {
                file: "../escaped.ts",
                exports: [{ name: "escapeFn", line: 1 }],
              },
            ],
          }),
          { exitCode: 1 },
        ),
      );
    });

    const provider = createTsDeadCodeProvider({ processRunner: runner, nodeExecutable: "node-custom" });
    const unit = makeTsUnit();
    const probe = await provider.probe({ workspaceRootAbs: repoDir, projectRootAbs: repoDir, projectUnit: unit });
    expect(probe.available).toBe(true);
    expect(probe.version).toBe("5.42.1");
    expect(probe.requiresExecutableConfigAuth).toBe(false);

    const res = await provider.scanDeadCode({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      timeoutMs: 10_000,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.tool).toBe("knip");
      expect(res.value.findings).toHaveLength(5);
      expect(res.value.findings.map((f) => f.kind)).toEqual([
        "unused_file",
        "unused_export",
        "unused_export",
        "unused_symbol",
        "unused_dependency",
      ]);
      expect(res.value.findings.some((f) => f.symbolName === "Service.deadMethod")).toBe(true);
      expect(res.value.findings.some((f) => f.dependencyName === "left-pad")).toBe(true);
      expect(res.value.limitations.some((l) => l.includes("2 entry/entries outside workspace boundary"))).toBe(true);
      expect(JSON.stringify(res.value)).not.toContain("host-secret-outside");
    }

    // Must use local node_modules/knip/bin/knip.js and NEVER invoke npx
    for (const [call] of runner.mock.calls) {
      expect(call.command).not.toBe("npx");
      expect(call.command).toBe("node-custom");
    }
  });

  it("refuses executable knip.ts config with 0 spawns unless authorized, and returns TOOLCHAIN_UNAVAILABLE when missing", async () => {
    const execRepo = makeTempDir("fasc-m26-knip-exec-");
    fs.writeFileSync(path.join(execRepo, "knip.ts"), "export default {};\n", "utf8");

    const spyRunner = vi.fn<TsExternalProcessRunner>(async () => ok(procOk("5.42.1")));
    const provider = createTsDeadCodeProvider({ processRunner: spyRunner });
    const unit = makeTsUnit();

    const denied = await provider.scanDeadCode({
      workspaceRootAbs: execRepo,
      projectRootAbs: execRepo,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("EXECUTABLE_CONFIG_AUTH_REQUIRED");
    }
    expect(spyRunner).toHaveBeenCalledTimes(0);

    const probe = await provider.probe({ workspaceRootAbs: execRepo, projectRootAbs: execRepo, projectUnit: unit });
    expect(probe.requiresExecutableConfigAuth).toBe(true);
    expect(probe.trustLevel).toBe("executable_repo_config");

    // Missing binary returns TOOLCHAIN_UNAVAILABLE
    const cleanRepo = makeTempDir("fasc-m26-knip-missing-");
    const missingRunner = vi.fn<TsExternalProcessRunner>(async () =>
      err({ code: "SPAWN_FAILED", message: "ENOENT" }),
    );
    const missingProvider = createTsDeadCodeProvider({ processRunner: missingRunner });
    const missingProbe = await missingProvider.probe({
      workspaceRootAbs: cleanRepo,
      projectRootAbs: cleanRepo,
      projectUnit: unit,
    });
    expect(missingProbe.available).toBe(false);

    const missingScan = await missingProvider.scanDeadCode({
      workspaceRootAbs: cleanRepo,
      projectRootAbs: cleanRepo,
      projectUnit: unit,
      timeoutMs: 10_000,
    });
    expect(missingScan.ok).toBe(false);
    if (!missingScan.ok) {
      expect(missingScan.error.code).toBe("TOOLCHAIN_UNAVAILABLE");
    }
  });

  it("degrades cleanly on malformed JSON and returns EXTERNAL_CHECK_FAILED on timeout", async () => {
    const repoDir = makeTempDir("fasc-m26-knip-bad-");
    const unit = makeTsUnit();

    const badJsonRunner = vi.fn<TsExternalProcessRunner>(async (req) =>
      req.args.includes("--version") ? ok(procOk("5.42.1")) : ok(procOk("{broken-json", { exitCode: 1 })),
    );
    const badRes = await createTsDeadCodeProvider({ processRunner: badJsonRunner }).scanDeadCode({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      timeoutMs: 5_000,
    });
    expect(badRes.ok).toBe(true);
    if (badRes.ok) {
      expect(badRes.value.findings).toEqual([]);
      expect(badRes.value.limitations.some((l) => l.includes("malformed"))).toBe(true);
    }

    const timeoutRunner = vi.fn<TsExternalProcessRunner>(async (req) =>
      req.args.includes("--version")
        ? ok(procOk("5.42.1"))
        : ok(procOk("", { timedOut: true, terminationReason: "timed_out", durationMs: 5_000 })),
    );
    const timeoutRes = await createTsDeadCodeProvider({ processRunner: timeoutRunner }).scanDeadCode({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      timeoutMs: 5_000,
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.error.code).toBe("EXTERNAL_CHECK_FAILED");
    }
  });
});
