import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  DEFAULT_CLI_PROCESS_RUNNER,
  isReadableRegularFile,
  probeCliCommandVersion,
  resolveEffectiveSubprojectRoot,
  runBoundedCliCommand,
} from "../../../platform/process/cliProbePrimitives.js";
import { createLanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ExternalCheckProbeResult,
  ExternalCheckProviderPort,
  ExternalCheckTrustLevel,
  ExternalDiagnosticRunResult,
  LanguagePortError,
  ProbeExternalCheckInput,
  RunExternalCheckInput,
} from "../../contracts/public.js";
import { parseDepcruiseJsonOutput, summarizeExternalItems } from "./tsExternalCheckParsers.js";
import type { TsExternalProcessRunner } from "./tsExternalLintCheck.js";

export interface TsDepcruiseCheckOptions {
  readonly processRunner?: TsExternalProcessRunner;
  readonly nodeExecutable?: string;
}

const TS_LANG = (() => {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
})();

const CONFIG_CANDIDATES = [
  { name: ".dependency-cruiser.json", executable: false },
  { name: ".dependency-cruiser.cjs", executable: true },
  { name: ".dependency-cruiser.js", executable: true },
  { name: ".dependency-cruiser.mjs", executable: true },
] as const;

interface DetectedConfig {
  readonly absPath: string;
  readonly workspacePath: WorkspacePath | undefined;
  readonly executable: boolean;
  readonly trustLevel: ExternalCheckTrustLevel;
}

function detectConfig(workspaceRootAbs: string, effectiveRoot: string): DetectedConfig | null {
  const boundary = createWorkspaceBoundary(workspaceRootAbs);
  const dirs = effectiveRoot === workspaceRootAbs ? [effectiveRoot] : [effectiveRoot, workspaceRootAbs];
  for (const dir of dirs) {
    for (const candidate of CONFIG_CANDIDATES) {
      const absPath = path.join(dir, candidate.name);
      if (!isReadableRegularFile(absPath)) continue;
      const wpRes = boundary.ok ? boundary.value.toWorkspacePath(absPath) : null;
      return {
        absPath,
        workspacePath: wpRes?.ok ? wpRes.value : undefined,
        executable: candidate.executable,
        trustLevel: candidate.executable ? "executable_repo_config" : "static_binary_data_config",
      };
    }
  }
  return null;
}

async function probeDepcruise(
  runner: TsExternalProcessRunner,
  cwd: string,
  roots: readonly string[],
  nodeExecutable: string,
): Promise<{ readonly command: string; readonly baseArgs: readonly string[]; readonly version: string | null } | null> {
  const candidates: { readonly command: string; readonly baseArgs: readonly string[] }[] = [];
  for (const root of roots) {
    if (root.length === 0) continue;
    const jsEntry = path.join(root, "node_modules", "dependency-cruiser", "bin", "dependency-cruise.mjs");
    if (isReadableRegularFile(jsEntry)) candidates.push({ command: nodeExecutable, baseArgs: [jsEntry] });
    const binEntry = path.join(root, "node_modules", ".bin", "depcruise");
    if (process.platform !== "win32" && isReadableRegularFile(binEntry)) {
      candidates.push({ command: binEntry, baseArgs: [] });
    }
  }
  candidates.push({ command: "depcruise", baseArgs: [] });

  for (const cand of candidates) {
    const version = await probeCliCommandVersion({
      runner,
      command: cand.command,
      args: [...cand.baseArgs, "--version"],
      cwd,
    });
    if (version !== null) return { command: cand.command, baseArgs: cand.baseArgs, version };
  }
  return null;
}

function resolveScanTarget(effectiveRoot: string): string {
  try {
    if (fs.statSync(path.join(effectiveRoot, "src")).isDirectory()) return "src";
  } catch {
    // Fallback to project root.
  }
  return ".";
}

async function probeDepcruiseProvider(
  runner: TsExternalProcessRunner,
  nodeExecutable: string,
  input: ProbeExternalCheckInput,
): Promise<ExternalCheckProbeResult> {
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const config = detectConfig(input.workspaceRootAbs, effectiveRoot);
  if (config === null) {
    return {
      toolId: "depcruise",
      available: false,
      version: null,
      trustLevel: "static_binary_data_config",
      requiresExecutableConfigAuth: false,
      detail: "No .dependency-cruiser.{json,cjs,js,mjs} configuration found.",
    };
  }
  const roots = [effectiveRoot, input.workspaceRootAbs, ...(input.readonlyLookupRoots ?? [])];
  const bin = await probeDepcruise(runner, effectiveRoot, roots, nodeExecutable);
  const cfgPathOpt = config.workspacePath !== undefined ? { detectedConfigPath: config.workspacePath } : {};
  if (bin === null) {
    return {
      toolId: "depcruise",
      available: false,
      version: null,
      trustLevel: config.trustLevel,
      requiresExecutableConfigAuth: config.executable,
      ...cfgPathOpt,
      detail: "dependency-cruiser CLI is not installed in project node_modules or PATH.",
    };
  }
  const cfgName = config.workspacePath ?? path.basename(config.absPath);
  return {
    toolId: "depcruise",
    available: true,
    version: bin.version,
    trustLevel: config.trustLevel,
    requiresExecutableConfigAuth: config.executable,
    ...cfgPathOpt,
    detail: config.executable
      ? `dependency-cruiser (${bin.version ?? "unknown"}) detected executable config '${cfgName}'; explicit authorization required.`
      : `dependency-cruiser (${bin.version ?? "unknown"}) detected static JSON config '${cfgName}'.`,
  };
}

async function runDepcruiseCheck(
  runner: TsExternalProcessRunner,
  nodeExecutable: string,
  input: RunExternalCheckInput,
): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const config = detectConfig(input.workspaceRootAbs, effectiveRoot);
  if (config === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: TS_LANG, message: "No .dependency-cruiser configuration found." });
  }
  if (config.executable && !input.executableConfigAuthorized) {
    return err({
      code: "EXECUTABLE_CONFIG_AUTH_REQUIRED",
      languageId: TS_LANG,
      message: `Refusing to execute '${config.workspacePath ?? path.basename(config.absPath)}' without explicit executable_config_execution authorization.`,
    });
  }
  const roots = [effectiveRoot, input.workspaceRootAbs, ...(input.readonlyLookupRoots ?? [])];
  const bin = await probeDepcruise(runner, effectiveRoot, roots, nodeExecutable);
  if (bin === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: TS_LANG, message: "dependency-cruiser CLI is unavailable." });
  }
  const configArg = path.relative(effectiveRoot, config.absPath) || config.absPath;
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: "depcruise",
    command: bin.command,
    args: [...bin.baseArgs, "--config", configArg, "--output-type", "json", "--no-cache", resolveScanTarget(effectiveRoot)],
    cwd: effectiveRoot,
    timeoutMs: input.timeoutMs,
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) return err({ code: "EXTERNAL_CHECK_FAILED", languageId: TS_LANG, message: execRes.error });

  const parsed = parseDepcruiseJsonOutput(execRes.value.stdout, input.workspaceRootAbs, effectiveRoot);
  return ok({
    tool: "depcruise",
    toolVersion: bin.version,
    category: "architecture_rule",
    trustLevel: config.trustLevel,
    durationMs: Date.now() - startedAt,
    truncated: execRes.value.outputTruncated,
    diagnostics: parsed.items,
    summary: summarizeExternalItems(parsed.items),
    limitations: [
      ...parsed.limitations,
      ...(execRes.value.outputTruncated ? ["depcruise JSON output was truncated at byte limit."] : []),
    ],
  });
}

export function createTsDepcruiseCheckProvider(
  options?: TsDepcruiseCheckOptions,
): ExternalCheckProviderPort {
  const runner = options?.processRunner ?? DEFAULT_CLI_PROCESS_RUNNER;
  const nodeExecutable = options?.nodeExecutable ?? process.execPath;
  return {
    id: "depcruise",
    category: "architecture_rule",
    executionTier: "tier1_exec",
    trustLevel: "executable_repo_config",
    probe: (input) => probeDepcruiseProvider(runner, nodeExecutable, input),
    runCheck: (input) => runDepcruiseCheck(runner, nodeExecutable, input),
  };
}
