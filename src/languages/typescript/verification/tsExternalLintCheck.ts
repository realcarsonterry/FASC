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
import { parseTsLintJsonOutput, summarizeExternalItems } from "./tsExternalCheckParsers.js";

export type TsExternalProcessRunner = CliProcessRunner;

export interface TsExternalLintCheckOptions {
  readonly processRunner?: TsExternalProcessRunner;
  readonly platform?: NodeJS.Platform;
}

const TS_LANG = (() => {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
})();

const TS_JS_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

interface ProbedTsLinter {
  readonly kind: "oxlint" | "biome";
  readonly command: string;
  readonly version: string | null;
}

async function probeLinter(
  runner: TsExternalProcessRunner,
  tool: "oxlint" | "biome",
  cwd: string,
  roots: readonly string[],
  platform: NodeJS.Platform,
): Promise<ProbedTsLinter | null> {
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

async function detectTsLinter(
  runner: TsExternalProcessRunner,
  platform: NodeJS.Platform,
  workspaceRootAbs: string,
  effectiveRoot: string,
  readonlyLookupRoots?: readonly string[],
): Promise<ProbedTsLinter | null> {
  const roots = [effectiveRoot, workspaceRootAbs, ...(readonlyLookupRoots ?? [])];
  return (
    (await probeLinter(runner, "oxlint", effectiveRoot, roots, platform)) ??
    (await probeLinter(runner, "biome", effectiveRoot, roots, platform))
  );
}

async function executeTsLintCheck(
  runner: TsExternalProcessRunner,
  platform: NodeJS.Platform,
  input: RunExternalCheckInput,
): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const tool = await detectTsLinter(runner, platform, input.workspaceRootAbs, effectiveRoot, input.readonlyLookupRoots);
  if (tool === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: TS_LANG, message: "Neither oxlint nor biome is available." });
  }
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

export function createTsExternalLintCheckProvider(
  options?: TsExternalLintCheckOptions,
): ExternalCheckProviderPort {
  const runner = options?.processRunner ?? DEFAULT_CLI_PROCESS_RUNNER;
  const platform = options?.platform ?? process.platform;
  return {
    id: "ts_lint",
    category: "lint",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    async probe(input: ProbeExternalCheckInput): Promise<ExternalCheckProbeResult> {
      const effectiveRoot = resolveEffectiveSubprojectRoot(
        input.workspaceRootAbs,
        input.projectRootAbs,
        input.projectUnit.rootPath,
      );
      const tool = await detectTsLinter(runner, platform, input.workspaceRootAbs, effectiveRoot, input.readonlyLookupRoots);
      return tool === null
        ? {
            toolId: "ts_lint",
            available: false,
            version: null,
            trustLevel: "static_binary_data_config",
            requiresExecutableConfigAuth: false,
            detail: "Neither oxlint nor biome is available in project node_modules or PATH.",
          }
        : {
            toolId: tool.kind,
            available: true,
            version: tool.version,
            trustLevel: "static_binary_data_config",
            requiresExecutableConfigAuth: false,
            detail: `${tool.kind} (${tool.version ?? "unknown"}) is available.`,
          };
    },
    runCheck: (input) => executeTsLintCheck(runner, platform, input),
  };
}
