import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  collectBoundaryNormalizedEntries,
  isReadableRegularFile,
  normalizeCliPathToWorkspace,
  parseJsonDocumentSafely,
  probeCliCommandVersion,
  runBoundedCliCommand,
} from "../../../platform/process/cliProbePrimitives.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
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

export interface PythonTachCheckOptions {
  readonly processRunner?: PythonProcessRunner;
  readonly platform?: NodeJS.Platform;
}

function detectTachConfig(
  workspaceRootAbs: string,
  effectiveRoot: string,
): WorkspacePath | null {
  const absPath = path.join(effectiveRoot, "tach.toml");
  if (!isReadableRegularFile(absPath)) return null;
  const boundary = createWorkspaceBoundary(workspaceRootAbs);
  const wpRes = boundary.ok ? boundary.value.toWorkspacePath(absPath) : null;
  return wpRes?.ok ? wpRes.value : ("tach.toml" as WorkspacePath);
}

async function probeTachBinary(
  runner: PythonProcessRunner,
  cwd: string,
  searchRoots: readonly string[],
  platform: NodeJS.Platform,
): Promise<{ readonly command: string; readonly version: string | null } | null> {
  const venv = discoverVenvInfo(searchRoots, platform);
  const venvExe = venv !== null ? resolveVenvExecutable(venv.venvDir, "tach", platform) : null;
  const candidates = venvExe !== null ? [venvExe, "tach"] : ["tach"];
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

function extractTachEntries(parsed: unknown): readonly unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  for (const key of ["errors", "violations", "boundary_errors"] as const) {
    if (Array.isArray(obj[key])) return obj[key];
  }
  return [];
}

function pickFirstString(entry: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = entry[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return "";
}

function pickLineNumber(entry: Record<string, unknown>): number {
  for (const key of ["line_number", "line"] as const) {
    const val = entry[key];
    if (typeof val === "number" && val >= 1) return val;
  }
  return 1;
}

function parseTachEntry(
  raw: unknown,
  boundary: WorkspaceBoundary,
  effectiveRoot: string,
): { readonly item: ExternalDiagnosticItem | null; readonly droppedOutside: boolean } {
  if (typeof raw !== "object" || raw === null) return { item: null, droppedOutside: false };
  const entry = raw as Record<string, unknown>;
  const rawFile = pickFirstString(entry, ["file_path", "file"]);
  if (rawFile.length === 0) return { item: null, droppedOutside: false };
  const wsFile = normalizeCliPathToWorkspace(boundary, effectiveRoot, rawFile);
  if (wsFile === null) return { item: null, droppedOutside: true };
  const ruleId = pickFirstString(entry, ["rule", "error_type"]) || "tach_boundary_violation";
  const depMod = pickFirstString(entry, ["import_mod_path"]);
  const fallbackMsg =
    depMod.length > 0
      ? `Forbidden module dependency on '${depMod}'.`
      : `Architecture boundary violation (${ruleId}).`;
  const message = pickFirstString(entry, ["message"]) || fallbackMsg;
  return {
    droppedOutside: false,
    item: {
      tool: "tach",
      category: "architecture_rule",
      ruleId,
      severity: "error",
      file: wsFile,
      line: pickLineNumber(entry),
      message,
      fingerprintSeed: depMod.length > 0 ? `${ruleId}|${wsFile}->${depMod}` : `${ruleId}|${message}`,
    },
  };
}

function parseTachOutput(stdout: string, workspaceRootAbs: string, effectiveRoot: string) {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok) return { items: [], limitations: ["tach returned malformed JSON output; diagnostics skipped."] };
  if (json.value === null) return { items: [], limitations: [] };
  const rawList = extractTachEntries(json.value);
  if (rawList === null) return { items: [], limitations: ["tach JSON output had an unrecognized structure."] };
  return collectBoundaryNormalizedEntries({
    rawEntries: rawList,
    workspaceRootAbs,
    toolLabel: "tach",
    mapEntry: (raw, boundary) => parseTachEntry(raw, boundary, effectiveRoot),
  });
}

function makeTachProbeResult(
  available: boolean,
  version: string | null,
  detail: string,
  detectedConfigPath?: WorkspacePath,
): ExternalCheckProbeResult {
  return {
    toolId: "tach",
    available,
    version,
    trustLevel: "static_binary_data_config",
    requiresExecutableConfigAuth: false,
    ...(detectedConfigPath !== undefined ? { detectedConfigPath } : {}),
    detail,
  };
}

async function probeTachProvider(
  runner: PythonProcessRunner,
  platform: NodeJS.Platform,
  input: ProbeExternalCheckInput,
): Promise<ExternalCheckProbeResult> {
  const effectiveRoot = resolveEffectivePythonProjectRoot(input.projectRootAbs, input.projectUnit.rootPath);
  const configPath = detectTachConfig(input.workspaceRootAbs, effectiveRoot);
  if (configPath === null) {
    return makeTachProbeResult(false, null, "No tach.toml found in Python project root.");
  }
  const roots = [effectiveRoot, input.workspaceRootAbs, ...(input.readonlyLookupRoots ?? [])];
  const tach = await probeTachBinary(runner, effectiveRoot, roots, platform);
  if (tach === null) {
    return makeTachProbeResult(false, null, "tach binary is not available in project .venv or PATH.", configPath);
  }
  return makeTachProbeResult(true, tach.version, `tach (${tach.version ?? "unknown"}) detected '${configPath}'.`, configPath);
}

async function runTachCheck(
  runner: PythonProcessRunner,
  platform: NodeJS.Platform,
  input: RunExternalCheckInput,
): Promise<Result<ExternalDiagnosticRunResult, LanguagePortError>> {
  const startedAt = Date.now();
  const effectiveRoot = resolveEffectivePythonProjectRoot(input.projectRootAbs, input.projectUnit.rootPath);
  if (detectTachConfig(input.workspaceRootAbs, effectiveRoot) === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: PYTHON_LANGUAGE_ID, message: "No tach.toml found." });
  }
  const roots = [effectiveRoot, input.workspaceRootAbs, ...(input.readonlyLookupRoots ?? [])];
  const tach = await probeTachBinary(runner, effectiveRoot, roots, platform);
  if (tach === null) {
    return err({ code: "TOOLCHAIN_UNAVAILABLE", languageId: PYTHON_LANGUAGE_ID, message: "tach binary is unavailable." });
  }
  const execRes = await runBoundedCliCommand({
    runner,
    toolLabel: "tach",
    command: tach.command,
    args: ["check", "--output", "json"],
    cwd: effectiveRoot,
    timeoutMs: input.timeoutMs,
    envOverrides: { PYTHONDONTWRITEBYTECODE: "1", ...(input.envOverrides ?? {}) },
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!execRes.ok) return err({ code: "EXTERNAL_CHECK_FAILED", languageId: PYTHON_LANGUAGE_ID, message: execRes.error });

  const parsed = parseTachOutput(execRes.value.stdout, input.workspaceRootAbs, effectiveRoot);
  return ok({
    tool: "tach",
    toolVersion: tach.version,
    category: "architecture_rule",
    trustLevel: "static_binary_data_config",
    durationMs: Date.now() - startedAt,
    truncated: execRes.value.outputTruncated,
    diagnostics: parsed.items,
    summary: { total: parsed.items.length, errorCount: parsed.items.length, warningCount: 0, infoCount: 0 },
    limitations: [
      ...parsed.limitations,
      ...(execRes.value.outputTruncated ? ["tach output was truncated at byte limit."] : []),
    ],
  });
}

export function createPythonTachCheckProvider(
  options?: PythonTachCheckOptions,
): ExternalCheckProviderPort {
  const runner = options?.processRunner ?? DEFAULT_PYTHON_PROCESS_RUNNER;
  const platform = options?.platform ?? process.platform;
  return {
    id: "tach",
    category: "architecture_rule",
    executionTier: "tier1_exec",
    trustLevel: "static_binary_data_config",
    probe: (input) => probeTachProvider(runner, platform, input),
    runCheck: (input) => runTachCheck(runner, platform, input),
  };
}
