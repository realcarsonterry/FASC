import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectUnitDescriptor } from "../../../src/languages/contracts/public.js";
import {
  PYTHON_LANGUAGE_ID,
  createPythonRuffCheckProvider,
  createPythonTachCheckProvider,
} from "../../../src/languages/python/public.js";
import type { PythonProcessRunner } from "../../../src/languages/python/public.js";
import type { ProcessExecutionOutput } from "../../../src/platform/process/types.js";
import { formatProjectUnitId } from "../../../src/shared/languageId.js";
import { ok } from "../../../src/shared/result.js";
import { createWorkspacePath } from "../../../src/shared/workspacePath.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makePyUnit(): ProjectUnitDescriptor {
  const idRes = formatProjectUnitId({ languageId: PYTHON_LANGUAGE_ID, rootPath: "." });
  if (!idRes.ok) throw new Error(idRes.error.message);
  return {
    projectId: idRes.value,
    displayName: "py-test",
    language: PYTHON_LANGUAGE_ID,
    ecosystem: "python",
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
    durationMs: 4,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("languages/python/verification external checks (ruff & tach)", () => {
  it("runs ruff with --no-fix --no-cache, normalizes workspace paths, and filters WindowsApps stubs", async () => {
    const repoDir = makeTempDir("fasc-m25-py-ruff-");
    fs.mkdirSync(path.join(repoDir, "app"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "app", "service.py"), "import os\n", "utf8");

    const runner = vi.fn<PythonProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("ruff 0.9.4"));
      return ok(
        procOk(
          JSON.stringify([
            {
              code: "F401",
              message: "`os` imported but unused",
              filename: path.join(repoDir, "app", "service.py"),
              location: { row: 1, column: 8 },
            },
          ]),
          { exitCode: 1 },
        ),
      );
    });

    const provider = createPythonRuffCheckProvider({ processRunner: runner });
    const unit = makePyUnit();
    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(probe.available).toBe(true);
    expect(probe.version).toBe("0.9.4");

    const target = createWorkspacePath("app/service.py");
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
      expect(res.value.diagnostics).toHaveLength(1);
      expect(res.value.diagnostics[0]?.ruleId).toBe("F401");
      expect(res.value.diagnostics[0]?.file).toBe("app/service.py");
    }
    const execCall = runner.mock.calls.find((c) => c[0].args.includes("check"));
    expect(execCall?.[0].args).toContain("--no-fix");
    expect(execCall?.[0].args).toContain("--no-cache");

    // WindowsApps stub must be rejected
    const stubRunner = vi.fn<PythonProcessRunner>(async () =>
      ok(procOk("Python was not found; Microsoft Store WindowsApps")),
    );
    const stubProbe = await createPythonRuffCheckProvider({ processRunner: stubRunner }).probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
    });
    expect(stubProbe.available).toBe(false);
  });

  it("skips tach when tach.toml is absent (0 spawns), and parses boundary violations when present", async () => {
    const emptyDir = makeTempDir("fasc-m25-py-tach-none-");
    const spyRunner = vi.fn<PythonProcessRunner>(async () => ok(procOk("tach 0.25.0")));
    const noConfigProbe = await createPythonTachCheckProvider({ processRunner: spyRunner }).probe({
      workspaceRootAbs: emptyDir,
      projectRootAbs: emptyDir,
      projectUnit: makePyUnit(),
    });
    expect(noConfigProbe.available).toBe(false);
    expect(spyRunner).toHaveBeenCalledTimes(0);

    const repoDir = makeTempDir("fasc-m25-py-tach-");
    fs.mkdirSync(path.join(repoDir, "app"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "tach.toml"), "modules = []\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "app", "domain.py"), "import app.infra\n", "utf8");

    const runner = vi.fn<PythonProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("tach 0.25.0"));
      return ok(
        procOk(
          JSON.stringify({
            boundary_errors: [
              {
                file_path: "app/domain.py",
                line_number: 1,
                import_mod_path: "app.infra",
                rule: "domain_no_infra",
                message: "Module app.domain cannot depend on app.infra",
              },
            ],
          }),
          { exitCode: 1 },
        ),
      );
    });

    const provider = createPythonTachCheckProvider({ processRunner: runner });
    const res = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: makePyUnit(),
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.diagnostics).toHaveLength(1);
      expect(res.value.diagnostics[0]?.category).toBe("architecture_rule");
      expect(res.value.diagnostics[0]?.file).toBe("app/domain.py");
      expect(res.value.diagnostics[0]?.ruleId).toBe("domain_no_infra");
    }
  });
});
