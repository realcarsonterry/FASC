import os from "node:os";
import path from "node:path";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import {
  DEFAULT_CLI_PROCESS_RUNNER,
  isReadableFileOrDir,
  probeCliCommandVersion,
  runBoundedCliCommand,
} from "../../platform/process/cliProbePrimitives.js";
import type { CliProcessRunner } from "../../platform/process/cliProbePrimitives.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ExternalCheckProbeResult,
  ExternalCheckProviderPort,
  ExternalDiagnosticItem,
  ExternalDiagnosticRunResult,
  LanguagePortError,
  ProbeExternalCheckInput,
  RunExternalCheckInput,
} from "../../languages/contracts/public.js";
import { parseOpengrepJsonOutput } from "./opengrepParser.js";

export type OpengrepProcessRunner = CliProcessRunner;

export interface OpengrepCheckOptions {
  readonly processRunner?: OpengrepProcessRunner;
  readonly rulesPaths?: readonly string[];
}

const DEFAULT_RULE_CANDIDATES = [
  ".opengrep",
  ".semgrep",
  "opengrep.yml",
  "opengrep.yaml",
  ".semgrep.yml",
  ".semgrep.yaml",
] as const;

function detectLocalRules(
  workspaceRootAbs: string,
  projectRootAbs: string,
  explicitRules?: readonly string[],
): { readonly absPaths: readonly string[]; readonly detectedWorkspacePath?: WorkspacePath } {
  const boundary = createWorkspaceBoundary(workspaceRootAbs);
  const found: string[] = [];
  if (explicitRules !== undefined && explicitRules.length > 0) {
    for (const rulePath of explicitRules) {
      const abs = path.isAbsolute(rulePath) ? rulePath : path.resolve(workspaceRootAbs, rulePath);
      if (isReadableFileOrDir(abs)) found.push(abs);
    }
  } else {
    const dirs = projectRootAbs === workspaceRootAbs ? [projectRootAbs] : [projectRootAbs, workspaceRootAbs];
    for (const dir of dirs) {
      for (const relName of DEFAULT_RULE_CANDIDATES) {
        const abs = path.join(dir, relName);
        if (isReadableFileOrDir(abs) && !found.includes(abs)) found.push(abs);
      }
    }
  }
  const first = found[0];
  const wpRes = first !== undefined && boundary.ok ? boundary.value.toWorkspacePath(first) : null;
  return wpRes?.ok ? { absPaths: found, detectedWorkspacePath: wpRes.value } : { absPaths: found };
}

async function probeScannerBinary(
  runner: OpengrepProcessRunner,
  cwd: string,
): Promise<{ readonly tool: "opengrep" | "semgrep"; readonly command: string; readonly version: string | null } | null> {
  for (const tool of ["opengrep", "semgrep"] as const) {
    const version = await probeCliCommandVersion({
      runner,
      command: tool,
      args: ["--version"],
      cwd,
      envOverrides: { SEMGREP_SEND_METRICS: "off", SEMGREP_ENABLE_VERSION_CHECK: "0" },
    });
    if (version !== null) return { tool, command: tool, version };
  }
  return null;
}

function buildSecurityRunResult(
  tool: "opengrep" | "semgrep",
  version: string | null,
  items: readonly ExternalDiagnosticItem[],
  durationMs: number,
  truncated: boolean,
  limitations: readonly string[],
): ExternalDiagnosticRunResult {
  return {
    tool,
    toolVersion: version,
    category: "security",
    trustLevel: "static_binary_data_config",
    durationMs,
    truncated,
    diagnostics: items,
    summary: {
      total: items.length,
      errorCount: items.filter((d) => d.severity === "error").length,
      warningCount: items.filter((d) => d.severity === "warning").length,
      infoCount: items.filter((d) => d.severity === "info").length,
    },
    limitations,
  };
}

async function probeOpengrepProvider(
  runner: OpengrepProcessRunner,
  explicitRules: readonly string[] | undefined,
  input: ProbeExternalCheckInput,
): Promise<ExternalCheckProbeResult> {
  const rules = detectLocalRules(input.workspaceRootAbs, input.projectRootAbs, explicitRules);
  if (rules.absPaths.length === 0) {
    return {
      toolId: "opengrep",
      available: false,
      version: null,
      trustLevel: "static_binary_data_config",
      requiresExecutableConfigAuth: false,
      detail: "No local offline opengrep/semgrep rules found; cloud rule fetching is disabled.",
    };
  }
  const bin = await probeScannerBinary(runner, input.workspaceRootAbs);
  const cfgOpt = rules.detectedWorkspacePath !== undefined ? { detectedConfigPath: rules.detectedWorkspacePath } : {};
  return bin === null
    ? {
        toolId: "opengrep",
        available: false,
        version: null,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        ...cfgOpt,
        detail: "Neither opengrep nor semgrep binary is available on PATH.",
      }
    : {
        toolId: bin.tool,
        available: true,
        version: bin.version,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        ...cfgOpt,
        detail: `${bin.tool} (${bin.version ?? "unknown"}) ready with ${String(rules.absPaths.length)} local rule source(s).`,
      };
}

async function runOpengrepCheck(
  runner: OpengrepProcessRunner,
  explicitRules: readonly string[] | undefined,
  input: RunExternalCheckInput,
): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const rules = detectLocalRules(input.workspaceRootAbs, input.projectRootAbs, explicitRules);
  if (rules.absPaths.length === 0) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: input.projectUnit.language, message: "No local offline opengrep/semgrep rules found." });
  }
  const bin = await probeScannerBinary(runner, input.workspaceRootAbs);
  if (bin === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: input.projectUnit.language, message: "Neither opengrep nor semgrep binary is available." });
  }
  if (input.targetFiles !== undefined && input.targetFiles.length === 0) {
    return ok(buildSecurityRunResult(bin.tool, bin.version, [], Date.now() - startedAt, false, []));
  }
  const configArgs = rules.absPaths.flatMap((rulePath) => ["--config", rulePath]);
  const targets = input.targetFiles !== undefined ? [...input.targetFiles] : ["."];
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: bin.tool,
    command: bin.command,
    args: ["scan", "--json", "--metrics=off", ...configArgs, ...targets],
    cwd: input.workspaceRootAbs,
    timeoutMs: input.timeoutMs,
    envOverrides: {
      SEMGREP_SEND_METRICS: "off",
      SEMGREP_ENABLE_VERSION_CHECK: "0",
      XDG_CACHE_HOME: path.join(os.tmpdir(), "fasc-opengrep-cache"),
      ...(input.envOverrides ?? {}),
    },
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) {
    return err({ code: "EXTERNAL_CHECK_FAILED", languageId: input.projectUnit.language, message: execRes.error });
  }
  const parsed = parseOpengrepJsonOutput(bin.tool, execRes.value.stdout, input.workspaceRootAbs);
  const limitations = [
    ...parsed.limitations,
    ...(execRes.value.outputTruncated ? [`${bin.tool} output was truncated at byte limit.`] : []),
  ];
  return ok(buildSecurityRunResult(bin.tool, bin.version, parsed.items, Date.now() - startedAt, execRes.value.outputTruncated, limitations));
}

export function createOpengrepExternalCheckProvider(
  options?: OpengrepCheckOptions,
): ExternalCheckProviderPort {
  const runner = options?.processRunner ?? DEFAULT_CLI_PROCESS_RUNNER;
  return {
    id: "opengrep",
    category: "security",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    probe: (input) => probeOpengrepProvider(runner, options?.rulesPaths, input),
    runCheck: (input) => runOpengrepCheck(runner, options?.rulesPaths, input),
  };
}
