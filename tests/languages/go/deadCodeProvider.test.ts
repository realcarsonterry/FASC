import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import { GO_LANGUAGE_ID, createGoDeadCodeProvider } from "../../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../../src/languages/go/public.js";
import type { ProcessExecutionOutput } from "../../../src/platform/process/types.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { err, ok } from "../../../src/shared/result.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeGoUnit(): ProjectUnitDescriptor {
  const idRes = formatProjectUnitId({ languageId: GO_LANGUAGE_ID, rootPath: "." });
  if (!idRes.ok) throw new Error(idRes.error.message);
  return {
    projectId: idRes.value,
    displayName: "go-deadcode-test",
    language: GO_LANGUAGE_ID,
    ecosystem: "go",
    rootPath: ".",
    manifestPath: null,
    configFiles: [],
    sourceRoots: [],
    graphGranularity: "package",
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
    durationMs: 6,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("languages/go/verification goDeadCodeProvider (deadcode)", () => {
  it("parses deadcode -json ./... findings, passes Go env allowlist, and drops outside-workspace paths", async () => {
    const repoDir = makeTempDir("fasc-m26-go-deadcode-");
    fs.mkdirSync(path.join(repoDir, "internal", "legacy"), { recursive: true });
    const insideAbs = path.join(repoDir, "internal", "legacy", "old.go");
    fs.writeFileSync(insideAbs, "package legacy\nfunc LegacyHelper() {}\n", "utf8");
    const outsideAbs = path.join(os.tmpdir(), "gomodcache-leak", "dep.go");

    const runner = vi.fn<GoProcessRunner>(async (req) => {
      if (req.args.includes("-help")) {
        return ok(procOk("", { exitCode: 2, stderr: "Usage: deadcode [-json] packages\n" }));
      }
      return ok(
        procOk(
          JSON.stringify([
            {
              Name: "legacy",
              Path: "example.com/app/internal/legacy",
              Funcs: [
                {
                  Name: "LegacyHelper",
                  Position: { File: insideAbs, Line: 2, Col: 6 },
                  Generated: false,
                },
                {
                  Name: "ExternalCacheFn",
                  Position: { File: outsideAbs, Line: 42, Col: 1 },
                  Generated: false,
                },
              ],
            },
          ]),
        ),
      );
    });

    const provider = createGoDeadCodeProvider({ processRunner: runner });
    const unit = makeGoUnit();
    const probe = await provider.probe({ workspaceRootAbs: repoDir, projectRootAbs: repoDir, projectUnit: unit });
    expect(probe.available).toBe(true);
    expect(probe.requiresExecutableConfigAuth).toBe(false);

    const res = await provider.scanDeadCode({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      timeoutMs: 10_000,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.tool).toBe("deadcode");
      expect(res.value.findings).toHaveLength(1);
      expect(res.value.findings[0]).toMatchObject({
        tool: "deadcode",
        kind: "unused_symbol",
        file: "internal/legacy/old.go",
        line: 2,
        symbolName: "LegacyHelper",
        confidence: "high",
      });
      expect(res.value.limitations.some((l) => l.includes("1 entry/entries outside workspace boundary"))).toBe(true);
      expect(JSON.stringify(res.value)).not.toContain("gomodcache-leak");
    }

    const scanCall = runner.mock.calls.find((c) => c[0].args.includes("-json"));
    expect(scanCall?.[0].args).toEqual(["-json", "./..."]);
    expect(scanCall?.[0].extraAllowedEnvKeys).toEqual(
      expect.arrayContaining(["GOMODCACHE", "GOPATH", "GOCACHE", "GOROOT"]),
    );
  });

  it("returns TOOLCHAIN_UNAVAILABLE when missing, degrades cleanly on malformed JSON, and returns EXTERNAL_CHECK_FAILED on timeout", async () => {
    const repoDir = makeTempDir("fasc-m26-go-deadcode-neg-");
    const unit = makeGoUnit();

    const missingRunner = vi.fn<GoProcessRunner>(async () =>
      err({ code: "SPAWN_FAILED", message: "ENOENT" }),
    );
    const missingProvider = createGoDeadCodeProvider({ processRunner: missingRunner });
    expect((await missingProvider.probe({ workspaceRootAbs: repoDir, projectRootAbs: repoDir, projectUnit: unit })).available).toBe(false);
    const missingScan = await missingProvider.scanDeadCode({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      timeoutMs: 5_000,
    });
    expect(missingScan.ok).toBe(false);
    if (!missingScan.ok) expect(missingScan.error.code).toBe("TOOLCHAIN_UNAVAILABLE");

    const badJsonRunner = vi.fn<GoProcessRunner>(async (req) =>
      req.args.includes("-help") ? ok(procOk("Usage: deadcode -json")) : ok(procOk("<<malformed>>")),
    );
    const badRes = await createGoDeadCodeProvider({ processRunner: badJsonRunner }).scanDeadCode({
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

    const timeoutRunner = vi.fn<GoProcessRunner>(async (req) =>
      req.args.includes("-help")
        ? ok(procOk("Usage: deadcode -json"))
        : ok(procOk("", { timedOut: true, terminationReason: "timed_out", durationMs: 5_000 })),
    );
    const timeoutRes = await createGoDeadCodeProvider({ processRunner: timeoutRunner }).scanDeadCode({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      timeoutMs: 5_000,
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) expect(timeoutRes.error.code).toBe("EXTERNAL_CHECK_FAILED");
  });
});
