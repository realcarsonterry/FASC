import path from "node:path";
import {
  probeCliCommandVersion,
  runBoundedCliCommand,
  selectRelativeTargetFiles,
} from "../../../platform/process/cliProbePrimitives.js";
import type { CliProcessRunner } from "../../../platform/process/cliProbePrimitives.js";
import { createLanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  ExternalCheckProbeResult,
  ExternalCheckTrustLevel,
  ExternalDiagnosticRunResult,
  LanguagePortError,
  ProbeExternalCheckInput,
  RunExternalCheckInput,
} from "../../contracts/public.js";
import {
  describeEslintRisk,
  detectEslintConfig,
  locateLocalEslintBinary,
} from "./tsEslintConfigDetector.js";
import type { DetectedEslintConfig, LocatedLocalEslint } from "./tsEslintConfigDetector.js";
import { parseEslintJsonOutput } from "./tsEslintParser.js";
import type { ParsedEslintOutput } from "./tsEslintParser.js";
import { summarizeExternalItems } from "./tsExternalCheckParsers.js";

const TS_LANG = (() => {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
})();

const TS_JS_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

interface ResolvedEslintBinary {
  readonly command: string;
  readonly baseArgs: readonly string[];
  readonly version: string | null;
  readonly source: string;
}

interface EslintExecutionContext {
  readonly config: DetectedEslintConfig;
  readonly localBin: LocatedLocalEslint;
  readonly requiresAuth: boolean;
  readonly trustLevel: ExternalCheckTrustLevel;
  readonly riskSummary: string;
}

function buildExecutionContext(
  workspaceRootAbs: string,
  effectiveRoot: string,
  readonlyLookupRoots?: readonly string[],
): EslintExecutionContext | null {
  const config = detectEslintConfig(workspaceRootAbs, effectiveRoot);
  if (config === null) return null;
  const localBin = locateLocalEslintBinary(effectiveRoot, workspaceRootAbs, readonlyLookupRoots);
  const hasLocalBin = localBin.kind === "found";
  const requiresAuth = config.executableConfig || config.pluginExecutionRisk || hasLocalBin;
  return {
    config,
    localBin,
    requiresAuth,
    trustLevel: requiresAuth ? "executable_repo_config" : "static_binary_data_config",
    riskSummary: describeEslintRisk(config, hasLocalBin),
  };
}

function isEslintAuthorizedInProbe(
  authorized: ProbeExternalCheckInput["authorizedExecutableConfigTools"],
): boolean {
  if (authorized === "all") return true;
  return Array.isArray(authorized) && authorized.some((tool) => tool.trim() === "eslint");
}

async function resolveExecutableEslintCommand(params: {
  readonly runner: CliProcessRunner;
  readonly nodeExecutable: string;
  readonly cwd: string;
  readonly localBin: LocatedLocalEslint;
}): Promise<ResolvedEslintBinary | null> {
  if (params.localBin.kind === "found") {
    const version = await probeCliCommandVersion({
      runner: params.runner,
      command: params.nodeExecutable,
      args: [params.localBin.scriptAbs, "--version"],
      cwd: params.cwd,
    });
    return version !== null
      ? {
          command: params.nodeExecutable,
          baseArgs: [params.localBin.scriptAbs],
          version,
          source: params.localBin.sourceLabel,
        }
      : null;
  }
  const version = await probeCliCommandVersion({
    runner: params.runner,
    command: "eslint",
    args: ["--version"],
    cwd: params.cwd,
  });
  return version !== null
    ? { command: "eslint", baseArgs: [], version, source: "PATH:eslint" }
    : null;
}

function sanitizeStderrSnippet(stderr: string, roots: readonly string[]): string {
  let text = stderr.trim();
  for (const root of roots) {
    if (root.length === 0) continue;
    const posix = root.split(path.sep).join("/");
    text = text.split(root).join("<workspace>");
    if (posix !== root) text = text.split(posix).join("<workspace>");
  }
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 240 ? `${oneLine.slice(0, 240)}...` : oneLine;
}

function makeProbeResult(
  ctx: EslintExecutionContext,
  fields: { readonly available: boolean; readonly version: string | null; readonly detail: string },
): ExternalCheckProbeResult {
  const cfgPathOpt =
    ctx.config.workspacePath !== undefined ? { detectedConfigPath: ctx.config.workspacePath } : {};
  return {
    toolId: "eslint",
    available: fields.available,
    version: fields.version,
    trustLevel: ctx.trustLevel,
    requiresExecutableConfigAuth: ctx.requiresAuth,
    ...cfgPathOpt,
    detail: fields.detail,
  };
}

export async function probeEslintProvider(params: {
  readonly runner: CliProcessRunner;
  readonly nodeExecutable: string;
  readonly effectiveRoot: string;
  readonly input: ProbeExternalCheckInput;
}): Promise<ExternalCheckProbeResult> {
  const ctx = buildExecutionContext(
    params.input.workspaceRootAbs,
    params.effectiveRoot,
    params.input.readonlyLookupRoots,
  );
  if (ctx === null) {
    return {
      toolId: "eslint",
      available: false,
      version: null,
      trustLevel: "executable_repo_config",
      requiresExecutableConfigAuth: false,
      detail: "No ESLint configuration (eslint.config.* / .eslintrc* / package.json#eslintConfig) found.",
    };
  }
  if (ctx.localBin.kind === "rejected_escape") {
    return makeProbeResult(ctx, { available: false, version: null, detail: ctx.localBin.detail });
  }
  if (ctx.requiresAuth && !isEslintAuthorizedInProbe(params.input.authorizedExecutableConfigTools)) {
    return makeProbeResult(ctx, {
      available: true,
      version: ctx.localBin.kind === "found" ? ctx.localBin.version : null,
      detail: `ESLint ${ctx.config.format} config '${ctx.config.displayName}' detected (${ctx.riskSummary}); explicit executable_config_execution authorization required (0 spawns).`,
    });
  }
  const bin = await resolveExecutableEslintCommand({
    runner: params.runner,
    nodeExecutable: params.nodeExecutable,
    cwd: params.effectiveRoot,
    localBin: ctx.localBin,
  });
  if (bin === null) {
    return makeProbeResult(ctx, {
      available: false,
      version: null,
      detail: `ESLint ${ctx.config.format} config '${ctx.config.displayName}' found, but eslint binary is not available in trusted node_modules or PATH.`,
    });
  }
  return makeProbeResult(ctx, {
    available: true,
    version: bin.version,
    detail: `eslint (${bin.version ?? "unknown"}, source=${bin.source}) detected ${ctx.config.format} config '${ctx.config.displayName}' (${ctx.riskSummary}).`,
  });
}

function buildBaseLimitations(config: DetectedEslintConfig): readonly string[] {
  return config.hasCoexistingLegacyConfig
    ? [`[eslint] Both flat config ('${config.displayName}') and legacy .eslintrc config exist; flat config takes precedence.`]
    : [];
}

function buildEslintRunResult(params: {
  readonly ctx: EslintExecutionContext;
  readonly bin: ResolvedEslintBinary;
  readonly startedAt: number;
  readonly parsed: ParsedEslintOutput;
  readonly baseLimitations: readonly string[];
}): ExternalDiagnosticRunResult {
  return {
    tool: "eslint",
    toolVersion: params.bin.version,
    category: "lint",
    trustLevel: params.ctx.trustLevel,
    configPath: params.ctx.config.workspacePath ?? null,
    configFingerprint: params.ctx.config.configFingerprint,
    durationMs: Date.now() - params.startedAt,
    truncated: false,
    diagnostics: params.parsed.items,
    summary: summarizeExternalItems(params.parsed.items),
    limitations: [...params.baseLimitations, ...params.parsed.limitations],
  };
}

function validateAndParseEslintOutput(params: {
  readonly bin: ResolvedEslintBinary;
  readonly config: DetectedEslintConfig;
  readonly workspaceRootAbs: string;
  readonly effectiveRoot: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}): Result<ParsedEslintOutput, LanguagePortError> {
  const tag = `[eslint source=${params.bin.source} config=${params.config.displayName}]`;
  if (params.truncated) {
    return err({
      code: "EXTERNAL_CHECK_FAILED",
      languageId: TS_LANG,
      message: `${tag} JSON output was truncated at byte limit; refusing to treat partial output as zero issues.`,
    });
  }
  if (params.exitCode !== 0 && params.exitCode !== 1) {
    const excerpt = sanitizeStderrSnippet(params.stderr, [params.workspaceRootAbs, params.effectiveRoot]);
    const suffix = excerpt.length > 0 ? ` (${excerpt})` : "";
    return err({
      code: "EXTERNAL_CHECK_FAILED",
      languageId: TS_LANG,
      message: `${tag} exited with unexpected code ${String(params.exitCode ?? "null")}${suffix}.`,
    });
  }
  const parsed = parseEslintJsonOutput(params.stdout, params.workspaceRootAbs, params.effectiveRoot);
  if (!parsed.ok) {
    return err({ code: "EXTERNAL_CHECK_FAILED", languageId: TS_LANG, message: `${tag} ${parsed.error}` });
  }
  return ok(parsed.value);
}

async function prepareAuthorizedEslintContext(params: {
  readonly runner: CliProcessRunner;
  readonly nodeExecutable: string;
  readonly effectiveRoot: string;
  readonly input: RunExternalCheckInput;
}): Promise<Result<{ readonly ctx: EslintExecutionContext; readonly bin: ResolvedEslintBinary }, LanguagePortError>> {
  const ctx = buildExecutionContext(
    params.input.workspaceRootAbs,
    params.effectiveRoot,
    params.input.readonlyLookupRoots,
  );
  if (ctx === null) {
    return err({
      code: "TOOLCHAIN_UNAVAILABLE",
      languageId: TS_LANG,
      message: "No ESLint configuration (eslint.config.* / .eslintrc* / package.json#eslintConfig) found.",
    });
  }
  if (ctx.localBin.kind === "rejected_escape") {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: TS_LANG, message: ctx.localBin.detail });
  }
  if (ctx.requiresAuth && !params.input.executableConfigAuthorized) {
    return err({
      code: "EXECUTABLE_CONFIG_AUTH_REQUIRED",
      languageId: TS_LANG,
      message: `Refusing to execute ESLint ${ctx.config.format} config '${ctx.config.displayName}' (${ctx.riskSummary}) without explicit executable_config_execution authorization.`,
    });
  }
  const bin = await resolveExecutableEslintCommand({
    runner: params.runner,
    nodeExecutable: params.nodeExecutable,
    cwd: params.effectiveRoot,
    localBin: ctx.localBin,
  });
  if (bin === null) {
    return err({
      code: "TOOLCHAIN_UNAVAILABLE",
      languageId: TS_LANG,
      message: `ESLint binary is unavailable for ${ctx.config.format} config '${ctx.config.displayName}'.`,
    });
  }
  return ok({ ctx, bin });
}

export async function runEslintCheck(params: {
  readonly runner: CliProcessRunner;
  readonly nodeExecutable: string;
  readonly effectiveRoot: string;
  readonly input: RunExternalCheckInput;
}): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const prepared = await prepareAuthorizedEslintContext(params);
  if (!prepared.ok) return prepared;
  const { ctx, bin } = prepared.value;
  const baseLimitations = buildBaseLimitations(ctx.config);
  const targets = selectRelativeTargetFiles({
    ...(params.input.targetFiles !== undefined ? { targetFiles: params.input.targetFiles } : {}),
    workspaceRootAbs: params.input.workspaceRootAbs,
    projectRootAbs: params.effectiveRoot,
    extensionPattern: TS_JS_EXT_RE,
  });
  if (targets.skip) {
    return ok(buildEslintRunResult({ ctx, bin, startedAt, parsed: { items: [], limitations: [] }, baseLimitations }));
  }
  const envOverrides: Record<string, string> = {
    ...(params.input.envOverrides ?? {}),
    ...(ctx.config.format === "legacy" ? { ESLINT_USE_FLAT_CONFIG: "false" } : {}),
  };
  const execRes = await runBoundedCliCommand({
    runner: params.runner,
    toolLabel: "eslint",
    command: bin.command,
    args: [...bin.baseArgs, "--format", "json", "--no-cache", "--no-error-on-unmatched-pattern", ...targets.relativeArgs],
    cwd: params.effectiveRoot,
    timeoutMs: params.input.timeoutMs,
    ...(Object.keys(envOverrides).length > 0 ? { envOverrides } : {}),
    ...(params.input.signal !== undefined ? { signal: params.input.signal } : {}),
  });
  if (!execRes.ok) {
    return err({
      code: "EXTERNAL_CHECK_FAILED",
      languageId: TS_LANG,
      message: `[eslint source=${bin.source} config=${ctx.config.displayName}] ${execRes.error}`,
    });
  }
  const parsed = validateAndParseEslintOutput({
    bin,
    config: ctx.config,
    workspaceRootAbs: params.input.workspaceRootAbs,
    effectiveRoot: params.effectiveRoot,
    exitCode: execRes.value.exitCode,
    stdout: execRes.value.stdout,
    stderr: execRes.value.stderr,
    truncated: execRes.value.outputTruncated || execRes.value.stdoutTruncated,
  });
  if (!parsed.ok) return parsed;
  return ok(buildEslintRunResult({ ctx, bin, startedAt, parsed: parsed.value, baseLimitations }));
}
