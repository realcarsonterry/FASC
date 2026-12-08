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
  DeadCodeProviderPort,
  DeadCodeScanResult,
  ExternalCheckProbeResult,
  ExternalCheckTrustLevel,
  LanguagePortError,
  ProbeExternalCheckInput,
  ScanDeadCodeInput,
} from "../../contracts/public.js";
import type { TsExternalProcessRunner } from "./tsExternalLintCheck.js";
import { parseKnipJsonOutput } from "./tsKnipParser.js";

export interface TsDeadCodeProviderOptions {
  readonly processRunner?: TsExternalProcessRunner;
  readonly nodeExecutable?: string;
  readonly platform?: NodeJS.Platform;
}

const TS_LANG = (() => {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
})();

const EXECUTABLE_KNIP_CONFIGS = [
  "knip.ts",
  "knip.js",
  "knip.mjs",
  "knip.cjs",
  "knip.config.ts",
  "knip.config.js",
  "knip.config.mjs",
  "knip.config.cjs",
] as const;

const STATIC_KNIP_CONFIGS = ["knip.json", "knip.jsonc", ".knip.json", ".knip.jsonc"] as const;

interface DetectedKnipConfig {
  readonly executable: boolean;
  readonly trustLevel: ExternalCheckTrustLevel;
  readonly workspacePath: WorkspacePath | undefined;
  readonly fileName: string | undefined;
}

function findFirstConfig(
  dirs: readonly string[],
  names: readonly string[],
  workspaceRootAbs: string,
  executable: boolean,
): DetectedKnipConfig | null {
  const boundary = createWorkspaceBoundary(workspaceRootAbs);
  for (const dir of dirs) {
    for (const name of names) {
      const absPath = path.join(dir, name);
      if (!isReadableRegularFile(absPath)) continue;
      const wpRes = boundary.ok ? boundary.value.toWorkspacePath(absPath) : null;
      return {
        executable,
        trustLevel: executable ? "executable_repo_config" : "static_binary_data_config",
        workspacePath: wpRes?.ok ? wpRes.value : undefined,
        fileName: name,
      };
    }
  }
  return null;
}

function detectKnipConfig(workspaceRootAbs: string, effectiveRoot: string): DetectedKnipConfig {
  const dirs = effectiveRoot === workspaceRootAbs ? [effectiveRoot] : [effectiveRoot, workspaceRootAbs];
  return (
    findFirstConfig(dirs, EXECUTABLE_KNIP_CONFIGS, workspaceRootAbs, true) ??
    findFirstConfig(dirs, STATIC_KNIP_CONFIGS, workspaceRootAbs, false) ?? {
      executable: false,
      trustLevel: "static_binary_data_config",
      workspacePath: undefined,
      fileName: undefined,
    }
  );
}

async function probeKnipBinary(
  runner: TsExternalProcessRunner,
  cwd: string,
  roots: readonly string[],
  nodeExecutable: string,
  platform: NodeJS.Platform,
): Promise<{ readonly command: string; readonly baseArgs: readonly string[]; readonly version: string | null } | null> {
  const candidates: { readonly command: string; readonly baseArgs: readonly string[] }[] = [];
  for (const root of roots) {
    if (root.length === 0) continue;
    const jsEntry = path.join(root, "node_modules", "knip", "bin", "knip.js");
    if (isReadableRegularFile(jsEntry)) candidates.push({ command: nodeExecutable, baseArgs: [jsEntry] });
    const binName = platform === "win32" ? "knip.exe" : "knip";
    const binEntry = path.join(root, "node_modules", ".bin", binName);
    if (isReadableRegularFile(binEntry)) candidates.push({ command: binEntry, baseArgs: [] });
  }
  candidates.push({ command: "knip", baseArgs: [] });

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

async function probeTsDeadCode(
  runner: TsExternalProcessRunner,
  nodeExecutable: string,
  platform: NodeJS.Platform,
  input: ProbeExternalCheckInput,
): Promise<ExternalCheckProbeResult> {
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const config = detectKnipConfig(input.workspaceRootAbs, effectiveRoot);
  const cfgPathOpt = config.workspacePath !== undefined ? { detectedConfigPath: config.workspacePath } : {};
  const roots = [effectiveRoot, input.workspaceRootAbs, ...(input.readonlyLookupRoots ?? [])];
  const bin = await probeKnipBinary(runner, effectiveRoot, roots, nodeExecutable, platform);
  if (bin === null) {
    return {
      toolId: "knip",
      available: false,
      version: null,
      trustLevel: config.trustLevel,
      requiresExecutableConfigAuth: config.executable,
      ...cfgPathOpt,
      detail: "knip binary is not installed in local node_modules or PATH.",
    };
  }
  const cfgName = config.workspacePath ?? config.fileName ?? "knip config";
  return {
    toolId: "knip",
    available: true,
    version: bin.version,
    trustLevel: config.trustLevel,
    requiresExecutableConfigAuth: config.executable,
    ...cfgPathOpt,
    detail: config.executable
      ? `knip (${bin.version ?? "unknown"}) detected executable config '${cfgName}'; explicit authorization required.`
      : `knip (${bin.version ?? "unknown"}) is available.`,
  };
}

async function executeTsDeadCodeScan(
  runner: TsExternalProcessRunner,
  nodeExecutable: string,
  platform: NodeJS.Platform,
  input: ScanDeadCodeInput,
): Promise<Result<DeadCodeScanResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectiveSubprojectRoot(
    input.workspaceRootAbs,
    input.projectRootAbs,
    input.projectUnit.rootPath,
  );
  const config = detectKnipConfig(input.workspaceRootAbs, effectiveRoot);
  if (config.executable && input.executableConfigAuthorized !== true) {
    return err({
      code: "EXECUTABLE_CONFIG_AUTH_REQUIRED",
      languageId: TS_LANG,
      message: `Refusing to execute '${config.workspacePath ?? config.fileName ?? "knip"}' without explicit executable_config_execution authorization.`,
    });
  }
  const roots = [effectiveRoot, input.workspaceRootAbs];
  const bin = await probeKnipBinary(runner, effectiveRoot, roots, nodeExecutable, platform);
  if (bin === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: TS_LANG, message: "knip binary is unavailable." });
  }
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: "knip",
    command: bin.command,
    args: [...bin.baseArgs, "--reporter", "json"],
    cwd: effectiveRoot,
    timeoutMs: input.timeoutMs,
    ...(input.envOverrides !== undefined ? { envOverrides: input.envOverrides } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) return err({ code: "EXTERNAL_CHECK_FAILED", languageId: TS_LANG, message: execRes.error });

  const { exitCode, stdout, outputTruncated } = execRes.value;
  if (exitCode !== 0 && exitCode !== 1) {
    return err({
      code: "EXTERNAL_CHECK_FAILED",
      languageId: TS_LANG,
      message: `knip exited with unexpected code ${String(exitCode)}.`,
    });
  }
  const parsed = parseKnipJsonOutput(stdout, input.workspaceRootAbs, effectiveRoot);
  return ok({
    tool: "knip",
    toolVersion: bin.version,
    durationMs: Date.now() - startedAt,
    findings: parsed.findings,
    limitations: [
      ...parsed.limitations,
      ...(outputTruncated ? ["knip JSON output was truncated at byte limit."] : []),
    ],
  });
}

export function createTsDeadCodeProvider(
  options?: TsDeadCodeProviderOptions,
): DeadCodeProviderPort {
  const runner = options?.processRunner ?? DEFAULT_CLI_PROCESS_RUNNER;
  const nodeExecutable = options?.nodeExecutable ?? process.execPath;
  const platform = options?.platform ?? process.platform;
  return {
    id: "knip",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    probe: (input) => probeTsDeadCode(runner, nodeExecutable, platform, input),
    scanDeadCode: (input) => executeTsDeadCodeScan(runner, nodeExecutable, platform, input),
  };
}
