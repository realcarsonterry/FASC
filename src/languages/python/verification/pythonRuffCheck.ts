import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  collectBoundaryNormalizedEntries,
  normalizeCliPathToWorkspace,
  parseJsonDocumentSafely,
  probeCliCommandVersion,
  runBoundedCliCommand,
  selectRelativeTargetFiles,
} from "../../../platform/process/cliProbePrimitives.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  ExternalCheckProbeResult,
  ExternalCheckProviderPort,
  ExternalDiagnosticItem,
  ExternalDiagnosticRunResult,
  LanguagePortError,
  ProbeExternalCheckInput,
  RunExternalCheckInput,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import {
  DEFAULT_PYTHON_PROCESS_RUNNER,
  discoverVenvInfo,
  resolveEffectivePythonProjectRoot,
  resolveVenvExecutable,
} from "./pythonToolchainProbe.js";
import type { PythonProcessRunner } from "./pythonToolchainProbe.js";

export interface PythonRuffCheckOptions {
  readonly processRunner?: PythonProcessRunner;
  readonly platform?: NodeJS.Platform;
}

const PY_EXT_RE = /\.pyi?$/i;

async function probeRuffBinary(
  runner: PythonProcessRunner,
  cwd: string,
  searchRoots: readonly string[],
  platform: NodeJS.Platform,
): Promise<{ readonly command: string; readonly version: string | null } | null> {
  const candidates: string[] = [];
  const venv = discoverVenvInfo(searchRoots, platform);
  if (venv !== null) {
    const exe = resolveVenvExecutable(venv.venvDir, "ruff", platform);
    if (exe !== null) candidates.push(exe);
  }
  candidates.push("ruff");
  for (const command of candidates) {
    const version = await probeCliCommandVersion({
      runner,
      command,
      args: ["--version"],
      cwd,
      envOverrides: { PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (version !== null) return { command, version };
  }
  return null;
}

function parseRuffEntry(
  raw: unknown,
  boundary: WorkspaceBoundary,
  effectiveRoot: string,
): { readonly item: ExternalDiagnosticItem | null; readonly droppedOutside: boolean } {
  if (typeof raw !== "object" || raw === null) return { item: null, droppedOutside: false };
  const entry = raw as Record<string, unknown>;
  const rawFile = typeof entry["filename"] === "string" ? entry["filename"] : "";
  if (rawFile.length === 0) return { item: null, droppedOutside: false };
  const wsFile = normalizeCliPathToWorkspace(boundary, effectiveRoot, rawFile);
  if (wsFile === null) return { item: null, droppedOutside: true };
  const loc = (entry["location"] as Record<string, unknown> | undefined) ?? {};
  const line = typeof loc["row"] === "number" && loc["row"] >= 1 ? loc["row"] : 1;
  const col = typeof loc["column"] === "number" && loc["column"] >= 1 ? loc["column"] : undefined;
  const ruleId = typeof entry["code"] === "string" && entry["code"].length > 0 ? entry["code"] : "ruff_rule";
  const message = typeof entry["message"] === "string" ? entry["message"] : ruleId;
  return {
    droppedOutside: false,
    item: {
      tool: "ruff",
      category: "lint",
      ruleId,
      severity: "error",
      file: wsFile,
      line,
      ...(col !== undefined ? { column: col } : {}),
      message,
    },
  };
}

function parseRuffOutput(stdout: string, workspaceRootAbs: string, effectiveRoot: string) {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok) {
    return { items: [], limitations: ["ruff returned malformed JSON output; diagnostics skipped."] };
  }
  if (json.value === null) return { items: [], limitations: [] };
  if (!Array.isArray(json.value)) {
    return { items: [], limitations: ["ruff JSON output was not an array."] };
  }
  return collectBoundaryNormalizedEntries({
    rawEntries: json.value,
    workspaceRootAbs,
    toolLabel: "ruff",
    mapEntry: (raw, boundary) => parseRuffEntry(raw, boundary, effectiveRoot),
  });
}

async function probeRuffProvider(
  runner: PythonProcessRunner,
  platform: NodeJS.Platform,
  input: ProbeExternalCheckInput,
): Promise<ExternalCheckProbeResult> {
  const effectiveRoot = resolveEffectivePythonProjectRoot(input.projectRootAbs, input.projectUnit.rootPath);
  const roots = [effectiveRoot, input.workspaceRootAbs, ...(input.readonlyLookupRoots ?? [])];
  const ruff = await probeRuffBinary(runner, effectiveRoot, roots, platform);
  return ruff === null
    ? {
        toolId: "ruff",
        available: false,
        version: null,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: "ruff binary is not available in project .venv or PATH.",
      }
    : {
        toolId: "ruff",
        available: true,
        version: ruff.version,
        trustLevel: "static_binary_data_config",
        requiresExecutableConfigAuth: false,
        detail: `ruff (${ruff.version ?? "unknown"}) is available.`,
      };
}

async function runRuffCheck(
  runner: PythonProcessRunner,
  platform: NodeJS.Platform,
  input: RunExternalCheckInput,
): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectivePythonProjectRoot(input.projectRootAbs, input.projectUnit.rootPath);
  const roots = [effectiveRoot, input.workspaceRootAbs, ...(input.readonlyLookupRoots ?? [])];
  const ruff = await probeRuffBinary(runner, effectiveRoot, roots, platform);
  if (ruff === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: PYTHON_LANGUAGE_ID, message: "ruff binary is unavailable." });
  }
  const targets = selectRelativeTargetFiles({
    ...(input.targetFiles !== undefined ? { targetFiles: input.targetFiles } : {}),
    workspaceRootAbs: input.workspaceRootAbs,
    projectRootAbs: effectiveRoot,
    extensionPattern: PY_EXT_RE,
  });
  if (targets.skip) {
    return ok({
      tool: "ruff",
      toolVersion: ruff.version,
      category: "lint",
      trustLevel: "static_binary_data_config",
      durationMs: Date.now() - startedAt,
      truncated: false,
      diagnostics: [],
      summary: { total: 0, errorCount: 0, warningCount: 0, infoCount: 0 },
      limitations: [],
    });
  }
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: "ruff",
    command: ruff.command,
    args: ["check", "--output-format", "json", "--no-fix", "--no-cache", ...targets.relativeArgs],
    cwd: effectiveRoot,
    timeoutMs: input.timeoutMs,
    envOverrides: { PYTHONDONTWRITEBYTECODE: "1", ...(input.envOverrides ?? {}) },
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) return err({ code: "EXTERNAL_CHECK_FAILED", languageId: PYTHON_LANGUAGE_ID, message: execRes.error });

  const parsed = parseRuffOutput(execRes.value.stdout, input.workspaceRootAbs, effectiveRoot);
  return ok({
    tool: "ruff",
    toolVersion: ruff.version,
    category: "lint",
    trustLevel: "static_binary_data_config",
    durationMs: Date.now() - startedAt,
    truncated: execRes.value.outputTruncated,
    diagnostics: parsed.items,
    summary: { total: parsed.items.length, errorCount: parsed.items.length, warningCount: 0, infoCount: 0 },
    limitations: [
      ...parsed.limitations,
      ...(execRes.value.outputTruncated ? ["ruff output was truncated at byte limit."] : []),
    ],
  });
}

export function createPythonRuffCheckProvider(
  options?: PythonRuffCheckOptions,
): ExternalCheckProviderPort {
  const runner = options?.processRunner ?? DEFAULT_PYTHON_PROCESS_RUNNER;
  const platform = options?.platform ?? process.platform;
  return {
    id: "ruff",
    category: "lint",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    probe: (input) => probeRuffProvider(runner, platform, input),
    runCheck: (input) => runRuffCheck(runner, platform, input),
  };
}
