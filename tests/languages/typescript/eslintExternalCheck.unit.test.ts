import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExternalDiagnosticRunResult,
  ProjectUnitDescriptor,
} from "../../../src/languages/contracts/public.js";
import {
  TS_LINT_TOOL_IDS,
  TYPESCRIPT_LANGUAGE_ID,
  createTsExternalLintCheckProvider,
} from "../../../src/languages/typescript/public.js";
import type { TsExternalProcessRunner } from "../../../src/languages/typescript/public.js";
import { detectEslintConfig } from "../../../src/languages/typescript/verification/tsEslintConfigDetector.js";
import { parseEslintJsonOutput } from "../../../src/languages/typescript/verification/tsEslintParser.js";
import {
  DEFAULT_EXTERNAL_CHECKS_POLICY,
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  isExecutableConfigAuthorized,
  runExternalChecksGate,
  runVerificationPipeline,
} from "../../../src/modules/verification/public.js";
import type {
  ExecutionAuthorization,
  VerificationExternalChecksSnapshot,
} from "../../../src/modules/verification/public.js";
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
    displayName: "ts-eslint-test",
    language: TYPESCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    rootPath: ".",
    manifestPath: null,
    configFiles: [],
    sourceRoots: [],
    graphGranularity: "file",
  };
}

function wp(raw: string) {
  const res = createWorkspacePath(raw);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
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

function makeEslintJson(
  entries: ReadonlyArray<{
    readonly filePath: string;
    readonly messages: ReadonlyArray<Record<string, unknown>>;
  }>,
): string {
  return JSON.stringify(entries);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("tsEslintParser (D-16 structured JSON parsing & fail-closed guards)", () => {
  it("parses errors, warnings, info, and fatal parse errors while normalizing workspace paths and dropping out-of-workspace files", () => {
    const repoDir = makeTempDir("fasc-d16-parser-");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    const appAbs = path.join(repoDir, "src", "app.ts");
    fs.writeFileSync(appAbs, "export const x = 1;\n", "utf8");

    const stdout = makeEslintJson([
      {
        filePath: appAbs,
        messages: [
          {
            ruleId: "no-console",
            severity: 2,
            message: `Unexpected console statement in ${appAbs}`,
            line: 7,
            column: 3,
          },
          {
            ruleId: "prefer-const",
            severity: 1,
            message: "'x' is never reassigned.",
            line: 2,
            column: 1,
          },
          {
            ruleId: null,
            fatal: true,
            severity: 2,
            message: "Parsing error: Unexpected token",
            line: 10,
            column: 5,
          },
        ],
      },
      {
        filePath: path.join(os.tmpdir(), "outside-eslint-file.ts"),
        messages: [
          {
            ruleId: "no-var",
            severity: 2,
            message: "Unexpected var.",
            line: 1,
            column: 1,
          },
        ],
      },
    ]);

    const parsed = parseEslintJsonOutput(stdout, repoDir, repoDir);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.items).toHaveLength(3);
    expect(parsed.value.items[0]).toMatchObject({
      tool: "eslint",
      category: "lint",
      ruleId: "no-console",
      severity: "error",
      file: "src/app.ts",
      line: 7,
      column: 3,
    });
    expect(parsed.value.items[0]?.message).not.toContain(repoDir);
    expect(parsed.value.items[0]?.message).toContain("<workspace>");
    expect(parsed.value.items[1]).toMatchObject({
      ruleId: "prefer-const",
      severity: "warning",
      line: 2,
    });
    expect(parsed.value.items[2]).toMatchObject({
      ruleId: "eslint/fatal-parse-error",
      severity: "error",
      line: 10,
    });
    expect(parsed.value.limitations.some((l) => l.includes("outside workspace boundary"))).toBe(true);
  });

  it("fails closed on empty stdout, truncated/malformed JSON, non-array root, and malformed entries", () => {
    const repoDir = makeTempDir("fasc-d16-parser-fail-");
    expect(parseEslintJsonOutput("", repoDir, repoDir).ok).toBe(false);
    expect(parseEslintJsonOutput("   \n", repoDir, repoDir).ok).toBe(false);
    expect(parseEslintJsonOutput('[{"filePath":"src/a.ts","messages":[', repoDir, repoDir).ok).toBe(false);
    expect(parseEslintJsonOutput('{"diagnostics":[]}', repoDir, repoDir).ok).toBe(false);
    expect(parseEslintJsonOutput('[{"filePath": 123, "messages": []}]', repoDir, repoDir).ok).toBe(false);
    expect(
      parseEslintJsonOutput(
        JSON.stringify([{ filePath: path.join(repoDir, "src/a.ts"), messages: [{ severity: 99, message: "bad" }] }]),
        repoDir,
        repoDir,
      ).ok,
    ).toBe(false);
  });
});

describe("tsEslintConfigDetector (flat/legacy config & plugin execution risk)", () => {
  it("detects flat configs (js/mjs/cjs/ts) and flat precedence over coexisting legacy config", () => {
    const flatDir = makeTempDir("fasc-d16-flat-");
    fs.writeFileSync(path.join(flatDir, "eslint.config.mjs"), "export default [];\n", "utf8");
    fs.writeFileSync(path.join(flatDir, ".eslintrc.json"), '{"root":true}\n', "utf8");
    const flatCfg = detectEslintConfig(flatDir, flatDir);
    expect(flatCfg).toMatchObject({
      format: "flat",
      displayName: "eslint.config.mjs",
      executableConfig: true,
      pluginExecutionRisk: true,
      hasCoexistingLegacyConfig: true,
    });

    const tsFlatDir = makeTempDir("fasc-d16-flat-ts-");
    fs.writeFileSync(path.join(tsFlatDir, "eslint.config.ts"), "export default [];\n", "utf8");
    expect(detectEslintConfig(tsFlatDir, tsFlatDir)).toMatchObject({ format: "flat" });
  });

  it("detects legacy configs (.eslintrc*, package.json#eslintConfig) and plugin/parser/cascading risks", () => {
    const legacyPluginDir = makeTempDir("fasc-d16-legacy-plugin-");
    fs.writeFileSync(
      path.join(legacyPluginDir, ".eslintrc.json"),
      JSON.stringify({ root: true, plugins: ["@typescript-eslint"], extends: ["eslint:recommended"] }),
      "utf8",
    );
    const legacyPluginCfg = detectEslintConfig(legacyPluginDir, legacyPluginDir);
    expect(legacyPluginCfg).toMatchObject({
      format: "legacy",
      executableConfig: false,
      pluginExecutionRisk: true,
    });
    expect(legacyPluginCfg?.riskReasons).toContain("legacy_plugins_or_extends");

    const legacyPkgDir = makeTempDir("fasc-d16-legacy-pkg-");
    fs.writeFileSync(
      path.join(legacyPkgDir, "package.json"),
      JSON.stringify({ name: "pkg", eslintConfig: { root: true, parser: "@typescript-eslint/parser" } }),
      "utf8",
    );
    const pkgCfg = detectEslintConfig(legacyPkgDir, legacyPkgDir);
    expect(pkgCfg).toMatchObject({
      format: "legacy",
      displayName: "package.json#eslintConfig",
      pluginExecutionRisk: true,
    });
    expect(pkgCfg?.riskReasons).toContain("legacy_custom_parser_or_processor");

    const legacyCascadeDir = makeTempDir("fasc-d16-legacy-cascade-");
    fs.writeFileSync(path.join(legacyCascadeDir, ".eslintrc.yml"), "rules:\n  no-console: error\n", "utf8");
    const cascadeCfg = detectEslintConfig(legacyCascadeDir, legacyCascadeDir);
    expect(cascadeCfg).toMatchObject({ format: "legacy", pluginExecutionRisk: true });
    expect(cascadeCfg?.riskReasons).toContain("cascading_ancestor_config_risk");
  });
});

function createCoexistenceMockRunner(appAbs: string, invokedTools: string[]) {
  const versions: Readonly<Record<string, string>> = {
    oxlint: "oxlint 0.16.2",
    biome: "Version: 1.9.4",
    eslint: "v9.20.0",
  };
  return vi.fn<TsExternalProcessRunner>(async (req) => {
    if (req.args.includes("--version")) {
      const ver = versions[req.command];
      return ver !== undefined ? ok(procOk(ver)) : err({ code: "SPAWN_FAILED", message: "missing" });
    }
    invokedTools.push(req.command);
    if (req.command === "oxlint") {
      return ok(
        procOk(
          JSON.stringify({
            diagnostics: [
              {
                code: "no-console",
                severity: "warning",
                message: "Unexpected console statement.",
                filename: "src/app.ts",
                labels: [{ span: { line: 1, column: 1 } }],
              },
            ],
          }),
        ),
      );
    }
    if (req.command === "biome") {
      return ok(
        procOk(
          JSON.stringify({
            diagnostics: [
              {
                category: "lint/suspicious/noConsole",
                severity: "warning",
                description: "Unexpected console statement.",
                location: { path: { file: "src/app.ts" } },
              },
            ],
          }),
        ),
      );
    }
    return ok(
      procOk(
        makeEslintJson([
          {
            filePath: appAbs,
            messages: [{ ruleId: "no-console", severity: 2, message: "Unexpected console statement.", line: 1, column: 1 }],
          },
        ]),
        { exitCode: 1 },
      ),
    );
  });
}

describe("tsExternalLintCheck (coexistence priority, explicit tool selection, 0-spawn auth, fail-closed)", () => {
  it("enforces deterministic priority oxlint > biome > eslint and explicit selection without double-counting", async () => {
    expect(TS_LINT_TOOL_IDS).toEqual(["oxlint", "biome", "eslint"]);
    const repoDir = makeTempDir("fasc-d16-coexist-");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "eslint.config.mjs"), "export default [];\n", "utf8");
    const appAbs = path.join(repoDir, "src", "app.ts");
    fs.writeFileSync(appAbs, "console.log(1);\n", "utf8");

    const invokedTools: string[] = [];
    const allAvailableRunner = createCoexistenceMockRunner(appAbs, invokedTools);

    const unit = makeTsUnit();
    const target = [wp("src/app.ts")];

    // 1) Auto mode: oxlint wins over biome & eslint (only 1 linter runs -> 1 finding, zero double-counting)
    const autoProvider = createTsExternalLintCheckProvider({ processRunner: allAvailableRunner });
    const autoProbe = await autoProvider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      authorizedExecutableConfigTools: "all",
    });
    expect(autoProbe.toolId).toBe("oxlint");
    const autoRun = await autoProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: target,
      executableConfigAuthorized: true,
      timeoutMs: 10_000,
    });
    expect(autoRun.ok).toBe(true);
    if (autoRun.ok) {
      expect(autoRun.value.tool).toBe("oxlint");
      expect(autoRun.value.diagnostics).toHaveLength(1);
    }
    expect(invokedTools).toEqual(["oxlint"]);

    // 2) Explicit preferredTool: "eslint" runs ONLY eslint (never oxlint or biome -> 1 finding, zero double-counting)
    invokedTools.length = 0;
    const eslintProvider = createTsExternalLintCheckProvider({
      processRunner: allAvailableRunner,
      preferredTool: "eslint",
    });
    const eslintRun = await eslintProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: target,
      executableConfigAuthorized: true,
      timeoutMs: 10_000,
    });
    expect(eslintRun.ok).toBe(true);
    if (eslintRun.ok) {
      expect(eslintRun.value.tool).toBe("eslint");
      expect(eslintRun.value.diagnostics).toHaveLength(1);
      expect(eslintRun.value.configPath).toBe("eslint.config.mjs");
      expect(eslintRun.value.configFingerprint).toBeTruthy();
    }
    expect(invokedTools).toEqual(["eslint"]);

    // 3) Explicit per-call preferredTool: "biome" pins strictly to biome
    invokedTools.length = 0;
    const biomeRun = await autoProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: target,
      preferredTool: "biome",
      executableConfigAuthorized: true,
      timeoutMs: 10_000,
    });
    expect(biomeRun.ok).toBe(true);
    if (biomeRun.ok) {
      expect(biomeRun.value.tool).toBe("biome");
      expect(biomeRun.value.diagnostics).toHaveLength(1);
    }
    expect(invokedTools).toEqual(["biome"]);
  });

  it("enforces strict executable_config_execution auth (project_test_execution cannot substitute) with 0 spawns, and forbids --fix / cache", async () => {
    const testOnlyAuth: ExecutionAuthorization = {
      granted: true,
      scope: "project_test_execution",
      grantedBy: "unit-test",
    };
    const depcruiseOnlyAuth: ExecutionAuthorization = {
      granted: true,
      scope: "executable_config_execution",
      grantedBy: "unit-test",
      allowedExecutableConfigTools: ["depcruise"],
    };
    const eslintAuth: ExecutionAuthorization = {
      granted: true,
      scope: "executable_config_execution",
      grantedBy: "unit-test",
      allowedExecutableConfigTools: ["eslint"],
    };
    expect(isExecutableConfigAuthorized(testOnlyAuth, "eslint")).toBe(false);
    expect(isExecutableConfigAuthorized(depcruiseOnlyAuth, "eslint")).toBe(false);
    expect(isExecutableConfigAuthorized(eslintAuth, "eslint")).toBe(true);

    const repoDir = makeTempDir("fasc-d16-auth-");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "eslint.config.mjs"), "export default [];\n", "utf8");
    const appAbs = path.join(repoDir, "src", "app.ts");
    fs.writeFileSync(appAbs, "export const v = 1;\n", "utf8");

    const spyRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("v9.20.0"));
      return ok(procOk(makeEslintJson([{ filePath: appAbs, messages: [] }])));
    });

    const provider = createTsExternalLintCheckProvider({
      processRunner: spyRunner,
      preferredTool: "eslint",
    });
    const unit = makeTsUnit();

    // Unauthorized probe MUST spawn 0 processes!
    const unauthProbe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      authorizedExecutableConfigTools: [],
    });
    expect(unauthProbe.available).toBe(true);
    expect(unauthProbe.toolId).toBe("eslint");
    expect(unauthProbe.requiresExecutableConfigAuth).toBe(true);
    expect(unauthProbe.detectedConfigPath).toBe("eslint.config.mjs");
    expect(spyRunner).toHaveBeenCalledTimes(0);

    // Unauthorized runCheck MUST spawn 0 processes and return EXECUTABLE_CONFIG_AUTH_REQUIRED!
    const denied = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: [wp("src/app.ts")],
      executableConfigAuthorized: false,
      timeoutMs: 10_000,
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("EXECUTABLE_CONFIG_AUTH_REQUIRED");
    }
    expect(spyRunner).toHaveBeenCalledTimes(0);

    // Authorized runCheck executes with --format json --no-cache and NEVER --fix or --cache
    const allowed = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: [wp("src/app.ts")],
      executableConfigAuthorized: true,
      timeoutMs: 10_000,
    });
    expect(allowed.ok).toBe(true);
    const lintCall = spyRunner.mock.calls.find((call) => call[0].args.includes("--format"));
    expect(lintCall?.[0].args).toContain("--format");
    expect(lintCall?.[0].args).toContain("json");
    expect(lintCall?.[0].args).toContain("--no-cache");
    expect(lintCall?.[0].args).not.toContain("--fix");
    expect(lintCall?.[0].args).not.toContain("--fix-dry-run");
    expect(lintCall?.[0].args).not.toContain("--cache");
    expect(fs.existsSync(path.join(repoDir, ".eslintcache"))).toBe(false);
  });

  it("fails closed on missing eslint, truncated output, unexpected exit code 2, and malformed JSON (never reports 0 issues)", async () => {
    const repoDir = makeTempDir("fasc-d16-failclosed-");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, ".eslintrc.cjs"), "module.exports = { root: true };\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src", "app.ts"), "export const a = 1;\n", "utf8");
    const unit = makeTsUnit();
    const target = [wp("src/app.ts")];

    // 1) Missing tool -> TOOLCHAIN_UNAVAILABLE / probe available: false
    const missingRunner = vi.fn<TsExternalProcessRunner>(async () =>
      err({ code: "SPAWN_FAILED", message: "ENOENT" }),
    );
    const missingProvider = createTsExternalLintCheckProvider({
      processRunner: missingRunner,
      preferredTool: "eslint",
    });
    const missingProbe = await missingProvider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      authorizedExecutableConfigTools: ["eslint"],
    });
    expect(missingProbe.available).toBe(false);
    const missingRun = await missingProvider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: target,
      executableConfigAuthorized: true,
      timeoutMs: 5_000,
    });
    expect(missingRun.ok).toBe(false);
    if (!missingRun.ok) expect(missingRun.error.code).toBe("TOOLCHAIN_UNAVAILABLE");

    // 2) Truncated JSON output -> EXTERNAL_CHECK_FAILED (refuse to report 0 issues)
    const truncRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("v8.57.0"));
      // Also verify legacy config injects ESLINT_USE_FLAT_CONFIG=false
      expect(req.envOverrides?.["ESLINT_USE_FLAT_CONFIG"]).toBe("false");
      return ok(procOk('[{"filePath":"src/app.ts"', { outputTruncated: true, stdoutTruncated: true }));
    });
    const truncRes = await createTsExternalLintCheckProvider({
      processRunner: truncRunner,
      preferredTool: "eslint",
    }).runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: target,
      executableConfigAuthorized: true,
      timeoutMs: 5_000,
    });
    expect(truncRes.ok).toBe(false);
    if (!truncRes.ok) {
      expect(truncRes.error.code).toBe("EXTERNAL_CHECK_FAILED");
      expect(truncRes.error.message).toContain("truncated");
    }

    // 3) Unexpected exit code 2 -> EXTERNAL_CHECK_FAILED + redacted host path
    const exit2Runner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("v8.57.0"));
      return ok(procOk("", { exitCode: 2, stderr: `Oops! Cannot load plugin at ${repoDir}/bad.cjs` }));
    });
    const exit2Res = await createTsExternalLintCheckProvider({
      processRunner: exit2Runner,
      preferredTool: "eslint",
    }).runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: target,
      executableConfigAuthorized: true,
      timeoutMs: 5_000,
    });
    expect(exit2Res.ok).toBe(false);
    if (!exit2Res.ok) {
      expect(exit2Res.error.code).toBe("EXTERNAL_CHECK_FAILED");
      expect(exit2Res.error.message).toContain("unexpected code 2");
      expect(exit2Res.error.message).not.toContain(repoDir);
    }

    // 4) Malformed JSON with exit 0 -> EXTERNAL_CHECK_FAILED
    const badJsonRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("v8.57.0"));
      return ok(procOk("not-json-at-all", { exitCode: 0 }));
    });
    const badJsonRes = await createTsExternalLintCheckProvider({
      processRunner: badJsonRunner,
      preferredTool: "eslint",
    }).runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: target,
      executableConfigAuthorized: true,
      timeoutMs: 5_000,
    });
    expect(badJsonRes.ok).toBe(false);
    if (!badJsonRes.ok) expect(badJsonRes.error.code).toBe("EXTERNAL_CHECK_FAILED");
  });

  it("locates repo-local node_modules/eslint/bin/eslint.js statically (0 spawns when unauthorized) and executes via nodeExecutable when authorized", async () => {
    const repoDir = makeTempDir("fasc-d16-local-bin-");
    const eslintBinDir = path.join(repoDir, "node_modules", "eslint", "bin");
    fs.mkdirSync(eslintBinDir, { recursive: true });
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    const eslintScript = path.join(eslintBinDir, "eslint.js");
    fs.writeFileSync(eslintScript, "// mock eslint entry\n", "utf8");
    fs.writeFileSync(
      path.join(repoDir, "node_modules", "eslint", "package.json"),
      JSON.stringify({ name: "eslint", version: "9.22.1" }),
      "utf8",
    );
    // Even pure data-only legacy config with root:true MUST require auth when executing repo-local node_modules/eslint
    fs.writeFileSync(path.join(repoDir, ".eslintrc.json"), JSON.stringify({ root: true, rules: {} }), "utf8");
    const appAbs = path.join(repoDir, "src", "app.ts");
    fs.writeFileSync(appAbs, "export const a = 1;\n", "utf8");

    const spyRunner = vi.fn<TsExternalProcessRunner>(async (req) => {
      if (req.args.includes("--version")) return ok(procOk("v9.22.1"));
      return ok(procOk(makeEslintJson([{ filePath: appAbs, messages: [] }])));
    });
    const provider = createTsExternalLintCheckProvider({
      processRunner: spyRunner,
      nodeExecutable: "/custom/node",
      preferredTool: "eslint",
    });
    const unit = makeTsUnit();

    // Unauthorized probe reads package.json version statically with 0 spawns!
    const probe = await provider.probe({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      authorizedExecutableConfigTools: [],
    });
    expect(probe.available).toBe(true);
    expect(probe.toolId).toBe("eslint");
    expect(probe.version).toBe("9.22.1");
    expect(probe.requiresExecutableConfigAuth).toBe(true);
    expect(spyRunner).toHaveBeenCalledTimes(0);

    // Authorized runCheck executes via nodeExecutable [realScriptAbs, "--format", "json", "--no-cache", ...]
    const runRes = await provider.runCheck({
      workspaceRootAbs: repoDir,
      projectRootAbs: repoDir,
      projectUnit: unit,
      targetFiles: [wp("src/app.ts")],
      executableConfigAuthorized: true,
      timeoutMs: 10_000,
    });
    expect(runRes.ok).toBe(true);
    const lintCall = spyRunner.mock.calls.find((call) => call[0].args.includes("--format"));
    expect(lintCall?.[0].command).toBe("/custom/node");
    expect(lintCall?.[0].args[0]).toBe(fs.realpathSync.native(eslintScript));
    expect(lintCall?.[0].args).toContain("--no-cache");
    expect(lintCall?.[0].envOverrides?.["ESLINT_USE_FLAT_CONFIG"]).toBe("false");
  });
});

describe("externalChecksGate fail-closed on config drift & execution failures", () => {
  function makeEslintRun(overrides: Partial<ExternalDiagnosticRunResult> = {}): ExternalDiagnosticRunResult {
    return {
      tool: "eslint",
      toolVersion: "9.20.0",
      category: "lint",
      trustLevel: "executable_repo_config",
      configPath: wp("eslint.config.mjs"),
      configFingerprint: "fp-baseline-1111",
      durationMs: 10,
      truncated: false,
      diagnostics: [],
      summary: { total: 0, errorCount: 0, warningCount: 0, infoCount: 0 },
      limitations: [],
      ...overrides,
    };
  }

  it("returns inconclusive(TOOLCHAIN_INCOMPARABLE) on config fingerprint drift even when another checker passes, and lifts limitations to top-level", async () => {
    const opengrepRun: ExternalDiagnosticRunResult = {
      tool: "opengrep",
      toolVersion: "1.0.0",
      category: "security",
      trustLevel: "static_binary_data_config",
      durationMs: 5,
      truncated: false,
      diagnostics: [],
      summary: { total: 0, errorCount: 0, warningCount: 0, infoCount: 0 },
      limitations: [],
    };
    const baseSnap: VerificationExternalChecksSnapshot = {
      runs: [opengrepRun, makeEslintRun({ configFingerprint: "fp-baseline-1111" })],
      skippedTools: [],
      warnings: [],
      limitations: [],
    };
    const candSnap: VerificationExternalChecksSnapshot = {
      runs: [opengrepRun, makeEslintRun({ configFingerprint: "fp-drifted-9999" })],
      skippedTools: [],
      warnings: [],
      limitations: [],
    };

    const gateReport = await runExternalChecksGate({
      provider: {
        collectBaseline: () => ok(baseSnap),
        collectCandidate: () => ok(candSnap),
      },
      policy: DEFAULT_EXTERNAL_CHECKS_POLICY,
    });
    expect(gateReport.status).toBe("inconclusive");
    expect(gateReport.reasonCode).toBe("TOOLCHAIN_INCOMPARABLE");
    expect(gateReport.details.kind).toBe("external_checks");
    if (gateReport.details.kind === "external_checks") {
      expect(gateReport.details.limitations.some((l) => l.includes("eslint") && l.includes("drifted"))).toBe(true);
    }

    // Pipeline propagates gate limitations and optional caveat to top-level VerificationReport.limitations
    const pipelineReport = await runVerificationPipeline({
      workspacePath: process.cwd(),
      policy: {
        ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
        gates: {
          typecheck: { enabled: false, required: false },
          public_api: { enabled: false, required: false },
          architecture_fitness: { enabled: false, required: false },
          external_checks: { enabled: true, required: true },
          project_tests: { enabled: false, required: false },
        },
      },
      externalChecksProvider: {
        collectBaseline: () => ok(baseSnap),
        collectCandidate: () => ok(candSnap),
      },
    });
    expect(pipelineReport.decision).toBe("inconclusive");
    expect(pipelineReport.limitations.some((l) => l.includes("eslint") && l.includes("drifted"))).toBe(true);
  });

  it("returns inconclusive(EXTERNAL_CHECK_FAILED) when an active checker fails on candidate instead of pretending 0 issues", async () => {
    const baseSnap: VerificationExternalChecksSnapshot = {
      runs: [makeEslintRun()],
      skippedTools: [],
      warnings: [],
      limitations: [],
    };
    const candSnap: VerificationExternalChecksSnapshot = {
      runs: [],
      skippedTools: [
        {
          toolId: "eslint",
          category: "lint",
          trustLevel: "executable_repo_config",
          reasonCode: "EXTERNAL_CHECK_FAILED",
          detail: "EXTERNAL_CHECK_FAILED: [eslint] JSON output was truncated at byte limit.",
        },
      ],
      warnings: ["EXTERNAL_CHECK_FAILED: [eslint] JSON output was truncated at byte limit."],
      limitations: ["EXTERNAL_CHECK_FAILED: [eslint] JSON output was truncated at byte limit."],
    };

    const gateReport = await runExternalChecksGate({
      provider: {
        collectBaseline: () => ok(baseSnap),
        collectCandidate: () => ok(candSnap),
      },
      policy: DEFAULT_EXTERNAL_CHECKS_POLICY,
    });
    expect(gateReport.status).toBe("inconclusive");
    expect(gateReport.reasonCode).toBe("EXTERNAL_CHECK_FAILED");
    expect(gateReport.details.kind).toBe("external_checks");
    if (gateReport.details.kind === "external_checks") {
      expect(gateReport.details.limitations.some((l) => l.includes("truncated"))).toBe(true);
    }
  });
});
