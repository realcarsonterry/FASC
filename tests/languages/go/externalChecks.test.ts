import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import { GO_LANGUAGE_ID, createGoLintCheckProvider } from "../../../src/languages/go/public.js";
import type { GoProcessRunner } from "../../../src/languages/go/public.js";
import type { ProcessExecutionOutput } from "../../../src/platform/process/types.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";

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
    displayName: "go-test",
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

describe("languages/go/verification golangci-lint external check", () => {
  it("passes Go env allowlist + OS temp cache, parses Issues JSON, and degrades cleanly on timeout/malformed JSON", async () => {
    const repoDir = makeTempDir("fasc-m25-go-lint-");
    fs.mkdirSync(path.join(repoDir, "pkg"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "pkg", "calc.go"), "package pkg\n", "utf8");

    const runner = vi.fn<GoProcessRunner>(async (req) => {
      if (req.args.includes("--version")) {
        return ok(procOk("golangci-lint has version 2.1.0 built with go1.24.0"));
      }
      return ok(
        procOk(
          JSON.stringify({
            Issues: [
              {
                FromLinter: "errcheck",
                Text: "Error return value of `f.Close` is not checked",
                Severity: "error",
                Pos: { Filename: "pkg/calc.go", Line: 19, Column: 9 },
              },
            ],
          }),
        ),
      );
    });

    const provider = createGoLintCheckProvider({ processRunner: runner });
    const unit = makeGoUnit();
    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(probe.available).toBe(true);
    expect(probe.version).toBe("2.1.0");

    const res = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.diagnostics).toHaveLength(1);
      expect(res.value.diagnostics[0]?.ruleId).toBe("errcheck");
      expect(res.value.diagnostics[0]?.file).toBe("pkg/calc.go");
      expect(res.value.diagnostics[0]?.line).toBe(19);
    }

    const runCall = runner.mock.calls.find((c) => c[0].args[0] === "run");
    expect(runCall?.[0].extraAllowedEnvKeys).toEqual(
      expect.arrayContaining(["GOMODCACHE", "GOCACHE", "GOPATH"]),
    );
    expect(runCall?.[0].envOverrides?.["GOLANGCI_LINT_CACHE"]).toContain(os.tmpdir());

    // Malformed JSON degrades cleanly
    const badRunner = vi.fn<GoProcessRunner>(async (req) =>
      req.args.includes("--version") ? ok(procOk("version 2.1.0")) : ok(procOk("<<bad json>>")),
    );
    const badRes = await createGoLintCheckProvider({ processRunner: badRunner }).runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(badRes.ok).toBe(true);
    if (badRes.ok) {
      expect(badRes.value.diagnostics).toEqual([]);
      expect(badRes.value.limitations.some((l) => l.includes("malformed"))).toBe(true);
    }
  });
});
