import path from "node:path";
import {
  DEFAULT_CLI_PROCESS_RUNNER,
  isReadableRegularFile,
  probeCliCommandVersion,
  resolveEffectiveSubprojectRoot,
  runBoundedCliCommand,
  selectRelativeTargetFiles,
} from "../../../platform/process/cliProbePrimitives.js";
import type { CliProcessRunner } from "../../../platform/process/cliProbePrimitives.js";
import { createLanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  ExternalCheckProbeResult,
  ExternalCheckProviderPort,
  ExternalDiagnosticRunResult,
  LanguagePortError,
  ProbeExternalCheckInput,
  RunExternalCheckInput,
} from "../../contracts/public.js";
import { detectEslintConfig } from "./tsEslintConfigDetector.js";
import { probeEslintProvider, runEslintCheck } from "./tsEslintRunner.js";
import { parseTsLintJsonOutput, summarizeExternalItems } from "./tsExternalCheckParsers.js";

export type TsExternalProcessRunner = CliProcessRunner;

export const TS_LINT_TOOL_IDS = ["oxlint", "biome", "eslint"] as const;
export type TsLintToolId = (typeof TS_LINT_TOOL_IDS)[number];
export type TsLintToolSelection = "auto" | TsLintToolId;

export interface TsExternalLintCheckOptions {
  readonly processRunner?: TsExternalProcessRunner;
  readonly platform?: NodeJS.Platform;
  readonly nodeExecutable?: string;
  readonly preferredTool?: TsLintToolSelection;
}

const TS_LANG = (() => {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
})();

const TS_JS_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

interface ProbedStaticTsLinter {
  readonly kind: "oxlint" | "biome";
  readonly command: string;
  readonly version: string | null;
}

function isTsLintToolId(value: string | undefined): value is TsLintToolId {
  return value === "oxlint" || value === "biome" || value === "eslint";
}

function resolveToolSelection(
  optionsPreferred: TsLintToolSelection,
  inputPreferred: string | undefined,
): TsLintToolSelection {
  if (isTsLintToolId(inputPreferred)) return inputPreferred;
  return optionsPreferred;
}

async function probeStaticLinter(
  runner: TsExternalProcessRunner,
  tool: "oxlint" | "biome",
  cwd: string,
  roots: readonly string[],
  platform: NodeJS.Platform,
): Promise<ProbedStaticTsLinter | null> {
  const names = platform === "win32" ? [`${tool}.exe`, tool] : [tool];
  const candidates: string[] = [];
  for (const root of roots) {
    if (root.length === 0) continue;
    for (const name of names) {
      const full = path.join(root, "node_modules", ".bin", name);
      if (isReadableRegularFile(full)) candidates.push(full);
    }
  }
  candidates.push(tool);
  for (const command of candidates) {
    const version = await probeCliCommandVersion({ runner, command, args: ["--version"], cwd });
    if (version !== null) return { kind: tool, command, version };
  }
  return null;
}

async function executeStaticLinter(
  runner: TsExternalProcessRunner,
  tool: ProbedStaticTsLinter,
  effectiveRoot: string,
  input: RunExternalCheckInput,
  startedAt: number,
): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const targets = selectRelativeTargetFiles({
    ...(input.targetFiles !== undefined ? { targetFiles: input.targetFiles } : {}),
    workspaceRootAbs: input.workspaceRootAbs,
    projectRootAbs: effectiveRoot,
    extensionPattern: TS_JS_EXT_RE,
  });
  if (targets.skip) {
    return ok({
      tool: tool.kind,
      toolVersion: tool.version,
      category: "lint",
      trustLevel: "static_binary_data_config",
      durationMs: Date.now() - startedAt,
      truncated: false,
      diagnostics: [],
      summary: summarizeExternalItems([]),
      limitations: [],
    });
  }
  const args =
    tool.kind === "oxlint"
      ? ["--format", "json", ...targets.relativeArgs]
      : ["check", "--reporter=json", "--no-errors-on-unmatched", ...targets.relativeArgs];
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: tool.kind,
    command: tool.command,
    args,
    cwd: effectiveRoot,
    timeoutMs: input.timeoutMs,
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) return err({ code: "EXTERNAL_CHECK_FAILED", languageId: TS_LANG, message: execRes.error });

  const parsed = parseTsLintJsonOutput(tool.kind, execRes.value.stdout, input.workspaceRootAbs, effectiveRoot);
  return ok({
    tool: tool.kind,
    toolVersion: tool.version,
    category: "lint",
    trustLevel: "static_binary_data_config",
    durationMs: Date.now() - startedAt,
    truncated: execRes.value.outputTruncated,
    diagnostics: parsed.items,
    summary: summarizeExternalItems(parsed.items),
    limitations: [
      ...parsed.limitations,
      ...(execRes.value.outputTruncated ? [`${tool.kind} output was truncated at byte limit.`] : []),
    ],
  });
}

function toStaticProbeResult(tool: "oxlint" | "biome", probed: ProbedStaticTsLinter | null): ExternalCheckProbeResult {
  return probed === null
    ? {
        toolId: tool,
        available: false,
        version: null,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: `${tool} is not available in project node_modules or PATH.`,
      }
    : {
        toolId: probed.kind,
        available: true,
        version: probed.version,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: `${probed.kind} (${probed.version ?? "unknown"}) is available.`,
      };
}

async function probeTsExternalLinter(params: {
  readonly runner: TsExternalProcessRunner;
  readonly platform: NodeJS.Platform;
  readonly nodeExecutable: string;
  readonly preferredTool: TsLintToolSelection;
  readonly input: ProbeExternalCheckInput;
}): Promise<ExternalCheckProbeResult> {
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    params.input.workspaceRootAbs,
    params.input.projectRootAbs,
    params.input.projectUnit.rootPath,
  );
  const selection = resolveToolSelection(params.preferredTool, params.input.preferredTool);
  const roots = [effectiveRoot, params.input.workspaceRootAbs, ...(params.input.readonlyLookupRoots ?? [])];

  if (selection === "oxlint" || selection === "biome") {
    const probed = await probeStaticLinter(params.runner, selection, effectiveRoot, roots, params.platform);
    return toStaticProbeResult(selection, probed);
  }
  if (selection === "eslint") {
    return probeEslintProvider({
      runner: params.runner,
      nodeExecutable: params.nodeExecutable,
      effectiveRoot,
      input: params.input,
    });
  }

  // Deterministic coexistence priority: oxlint > biome > eslint (single active linter, zero double-counting).
  const staticLinter =
    (await probeStaticLinter(params.runner, "oxlint", effectiveRoot, roots, params.platform)) ??
    (await probeStaticLinter(params.runner, "biome", effectiveRoot, roots, params.platform));
  if (staticLinter !== null) {
    return toStaticProbeResult(staticLinter.kind, staticLinter);
  }
  const eslintProbe = await probeEslintProvider({
    runner: params.runner,
    nodeExecutable: params.nodeExecutable,
    effectiveRoot,
    input: params.input,
  });
  if (eslintProbe.available || eslintProbe.detectedConfigPath !== undefined) {
    return eslintProbe;
  }
  return {
    toolId: "ts_lint",
    available: false,
    version: null,
    trustLevel: "static_binary_data_config",
    requiresExecutableConfigAuth: false,
    detail: "Neither oxlint, biome, nor eslint (with configuration) is available in project node_modules or PATH.",
  };
}

async function executeTsLintCheck(params: {
  readonly runner: TsExternalProcessRunner;
  readonly platform: NodeJS.Platform;
  readonly nodeExecutable: string;
  readonly preferredTool: TsLintToolSelection;
  readonly input: RunExternalCheckInput;
}): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    params.input.workspaceRootAbs,
    params.input.projectRootAbs,
    params.input.projectUnit.rootPath,
  );
  const selection = resolveToolSelection(params.preferredTool, params.input.preferredTool);
  const roots = [effectiveRoot, params.input.workspaceRootAbs, ...(params.input.readonlyLookupRoots ?? [])];

  if (selection === "oxlint" || selection === "biome") {
    const probed = await probeStaticLinter(params.runner, selection, effectiveRoot, roots, params.platform);
    if (probed === null) {
      return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: TS_LANG, message: `${selection} is not available.` });
    }
    return executeStaticLinter(params.runner, probed, effectiveRoot, params.input, startedAt);
  }
  if (selection === "eslint") {
    return runEslintCheck({
      runner: params.runner,
      nodeExecutable: params.nodeExecutable,
      effectiveRoot,
      input: params.input,
    });
  }

  const staticLinter =
    (await probeStaticLinter(params.runner, "oxlint", effectiveRoot, roots, params.platform)) ??
    (await probeStaticLinter(params.runner, "biome", effectiveRoot, roots, params.platform));
  if (staticLinter !== null) {
    return executeStaticLinter(params.runner, staticLinter, effectiveRoot, params.input, startedAt);
  }
  if (detectEslintConfig(params.input.workspaceRootAbs, effectiveRoot) !== null) {
    return runEslintCheck({
      runner: params.runner,
      nodeExecutable: params.nodeExecutable,
      effectiveRoot,
      input: params.input,
    });
  }
  return err({
    code: "TOOLCHAIN_UNAVAILABLE",
    languageId: TS_LANG,
    message: "Neither oxlint, biome, nor eslint (with configuration) is available.",
  });
}

export function createTsExternalLintCheckProvider(
  options?: TsExternalLintCheckOptions,
): ExternalCheckProviderPort {
  const runner = options?.processRunner ?? DEFAULT_CLI_PROCESS_RUNNER;
  const platform = options?.platform ?? process.platform;
  const nodeExecutable = options?.nodeExecutable ?? process.execPath;
  const preferredTool: TsLintToolSelection = options?.preferredTool ?? "auto";
  return {
    id: "ts_lint",
    category: "lint",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    probe: (input) =>
      probeTsExternalLinter({ runner, platform, nodeExecutable, preferredTool, input }),
    runCheck: (input) =>
      executeTsLintCheck({ runner, platform, nodeExecutable, preferredTool, input }),
  };
}
