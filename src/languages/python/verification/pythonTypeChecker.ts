import path from "node:path";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  CollectTypeDiagnosticsInput,
  LanguagePortError,
  UnifiedDiagnostic,
  UnifiedDiagnosticCategory,
  UnifiedDiagnosticsSnapshot,
  UnifiedDiagnosticsSummary,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID, inspectPythonProjectConfig } from "../runtime/pythonConfigParser.js";
import {
  DEFAULT_PYTHON_PROCESS_RUNNER,
  READONLY_VENV_ENV_KEY,
  discoverVenvInfo,
  probePythonTypeCheckerTool,
} from "./pythonToolchainProbe.js";
import type { ProbedToolSpec, PythonProcessRunner } from "./pythonToolchainProbe.js";

const MAX_TYPECHECK_OUTPUT_BYTES = 2 * 1024 * 1024;
const MYPY_LINE_PATTERN =
  /^(.+?):(\d+)(?::(\d+))?:\s*(error|warning|note):\s*(.+?)(?:\s+\[([^\]]+)\])?\s*$/;

export interface PythonTypeCheckerOptions {
  readonly processRunner?: PythonProcessRunner;
  readonly platform?: NodeJS.Platform;
}

function sanitizeHostRoots(text: string, roots: readonly string[]): string {
  let out = text;
  for (const root of roots) {
    if (root.length === 0) continue;
    const posixRoot = root.split(path.sep).join("/");
    out = out.split(root).join("<workspace>");
    if (posixRoot !== root) {
      out = out.split(posixRoot).join("<workspace>");
    }
  }
  return out;
}

function summarizeDiagnostics(diagnostics: readonly UnifiedDiagnostic[]): UnifiedDiagnosticsSummary {
  let errorCount = 0;
  let warningCount = 0;
  let suggestionCount = 0;
  let messageCount = 0;
  for (const diag of diagnostics) {
    if (diag.category === "error") errorCount += 1;
    else if (diag.category === "warning") warningCount += 1;
    else if (diag.category === "suggestion") suggestionCount += 1;
    else messageCount += 1;
  }
  return { total: diagnostics.length, errorCount, warningCount, suggestionCount, messageCount };
}

function resolveDiagFile(
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
  rawFile: string,
): WorkspacePath | null {
  const candidate = path.isAbsolute(rawFile) ? rawFile : path.resolve(projectRootAbs, rawFile);
  const resolved = boundary.resolveInside(candidate);
  return resolved.ok ? resolved.value.workspacePath : null;
}

function mapPyrightSeverity(raw: unknown): UnifiedDiagnosticCategory {
  if (raw === "error") return "error";
  if (raw === "warning") return "warning";
  return "message";
}

function parsePyrightRange(rawRange: unknown): { readonly line: number; readonly column: number } | null {
  if (typeof rawRange !== "object" || rawRange === null) return null;
  const start = (rawRange as { start?: unknown }).start;
  if (typeof start !== "object" || start === null) return null;
  const line = (start as { line?: unknown }).line;
  const character = (start as { character?: unknown }).character;
  if (typeof line !== "number" || typeof character !== "number") return null;
  return { line: line + 1, column: character + 1 };
}

export function parsePyrightJsonDiagnostics(params: {
  readonly stdout: string;
  readonly boundary: WorkspaceBoundary;
  readonly projectRootAbs: string;
  readonly sanitizeRoots: readonly string[];
}): Result<readonly UnifiedDiagnostic[], string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.stdout);
  } catch {
    return err("Pyright did not return valid JSON output.");
  }
  if (typeof parsed !== "object" || parsed === null) {
    return err("Pyright JSON root must be an object.");
  }
  const rawItems = (parsed as { generalDiagnostics?: unknown }).generalDiagnostics;
  if (!Array.isArray(rawItems)) {
    return err("Pyright JSON output is missing generalDiagnostics array.");
  }

  const diagnostics: UnifiedDiagnostic[] = [];
  for (const item of rawItems) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const rawFile = typeof record.file === "string" ? record.file : "";
    const rawMsg = typeof record.message === "string" ? record.message : "Pyright diagnostic";
    const rule = typeof record.rule === "string" && record.rule.length > 0 ? record.rule : "pyright";
    diagnostics.push({
      code: rule,
      category: mapPyrightSeverity(record.severity),
      message: sanitizeHostRoots(rawMsg.replace(/\s+/g, " ").trim(), params.sanitizeRoots),
      file: rawFile.length > 0 ? resolveDiagFile(params.boundary, params.projectRootAbs, rawFile) : null,
      position: parsePyrightRange(record.range),
      source: "pyright",
    });
  }
  return ok(diagnostics);
}

export function parseMypyTextDiagnostics(params: {
  readonly stdout: string;
  readonly boundary: WorkspaceBoundary;
  readonly projectRootAbs: string;
  readonly sanitizeRoots: readonly string[];
}): readonly UnifiedDiagnostic[] {
  const diagnostics: UnifiedDiagnostic[] = [];
  for (const rawLine of params.stdout.split(/\r?\n/)) {
    const match = MYPY_LINE_PATTERN.exec(rawLine.trim());
    if (match === null) continue;
    const rawFile = match[1] ?? "";
    const lineNum = Number.parseInt(match[2] ?? "1", 10);
    const colNum = match[3] !== undefined ? Number.parseInt(match[3], 10) : 1;
    const rawSev = match[4] ?? "error";
    const rawMsg = match[5] ?? "";
    const code = match[6] ?? "mypy";
    const category: UnifiedDiagnosticCategory =
      rawSev === "error" ? "error" : rawSev === "warning" ? "warning" : "message";

    diagnostics.push({
      code,
      category,
      message: sanitizeHostRoots(rawMsg.trim(), params.sanitizeRoots),
      file: resolveDiagFile(params.boundary, params.projectRootAbs, rawFile),
      position: { line: Number.isNaN(lineNum) ? 1 : lineNum, column: Number.isNaN(colNum) ? 1 : colNum },
      source: "mypy",
    });
  }
  return diagnostics;
}

function buildMergedPythonPath(
  boundary: WorkspaceBoundary,
  sourceRoots: readonly string[],
  incomingPythonPath: string | undefined,
): string | null {
  const entries: string[] = [];
  for (const rel of sourceRoots) {
    const abs = rel === "." ? boundary.canonicalRoot : path.resolve(boundary.canonicalRoot, rel);
    const check = boundary.resolveInside(abs);
    if (check.ok) entries.push(check.value.absolutePath);
  }
  if (incomingPythonPath !== undefined && incomingPythonPath.trim().length > 0) {
    for (const seg of incomingPythonPath.split(path.delimiter)) {
      if (seg.trim().length > 0) entries.push(seg.trim());
    }
  }
  const deduped = [...new Set(entries)];
  return deduped.length > 0 ? deduped.join(path.delimiter) : null;
}

function buildToolArgs(
  tool: ProbedToolSpec,
  venvPythonExe: string | null,
  platform: NodeJS.Platform,
): readonly string[] {
  if (tool.toolName === "pyright") {
    const extra = venvPythonExe !== null ? ["--pythonpath", venvPythonExe] : [];
    return [...tool.baseArgs, "--outputjson", ...extra];
  }
  const nullCacheDir = platform === "win32" ? "NUL" : "/dev/null";
  return [
    ...tool.baseArgs,
    "--no-error-summary",
    "--show-column-numbers",
    "--no-incremental",
    `--cache-dir=${nullCacheDir}`,
    ".",
  ];
}

function collectVenvSearchDirs(
  projectRootAbs: string,
  workspaceRootAbs: string,
  envOverrides: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform,
): { readonly venvDirs: readonly string[]; readonly venvPythonExe: string | null } {
  const roots = [projectRootAbs, workspaceRootAbs];
  const readonlyVenv = envOverrides?.[READONLY_VENV_ENV_KEY];
  if (readonlyVenv !== undefined && readonlyVenv.length > 0) {
    roots.push(readonlyVenv);
  }
  const venvInfo = discoverVenvInfo(roots, platform);
  if (venvInfo === null) {
    return { venvDirs: [], venvPythonExe: null };
  }
  return { venvDirs: [venvInfo.venvDir], venvPythonExe: venvInfo.pythonExe };
}

function parseCheckerProcessOutput(params: {
  readonly tool: ProbedToolSpec;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly boundary: WorkspaceBoundary;
  readonly projectRootAbs: string;
}): Result<readonly UnifiedDiagnostic[], LanguagePortError> {
  const { tool, exitCode, stdout, boundary, projectRootAbs } = params;
  if (exitCode !== 0 && exitCode !== 1) {
    return err({
      code: "VERIFICATION_FAILED",
      languageId: PYTHON_LANGUAGE_ID,
      message: `${tool.toolName} exited abnormally with code ${String(exitCode ?? "null")}.`,
    });
  }
  const sanitizeRoots = [projectRootAbs, boundary.canonicalRoot];
  if (tool.toolName === "pyright") {
    const parsed = parsePyrightJsonDiagnostics({ stdout, boundary, projectRootAbs, sanitizeRoots });
    return parsed.ok
      ? ok(parsed.value)
      : err({ code: "VERIFICATION_FAILED", languageId: PYTHON_LANGUAGE_ID, message: parsed.error });
  }
  return ok(parseMypyTextDiagnostics({ stdout, boundary, projectRootAbs, sanitizeRoots }));
}

interface PreparedTypeCheckContext {
  readonly boundary: WorkspaceBoundary;
  readonly projectRootAbs: string;
  readonly venvDirs: readonly string[];
  readonly venvPythonExe: string | null;
  readonly envOverrides: Record<string, string>;
}

function prepareTypeCheckContext(
  input: CollectTypeDiagnosticsInput,
  platform: NodeJS.Platform,
): Result<PreparedTypeCheckContext, LanguagePortError> {
  const boundaryResult = createWorkspaceBoundary(input.workspaceRootAbs);
  if (!boundaryResult.ok) {
    return err({ code: "VERIFICATION_FAILED", languageId: PYTHON_LANGUAGE_ID, message: boundaryResult.error.message });
  }
  const boundary = boundaryResult.value;
  const projectRootRes = resolveProjectRoot(boundary.canonicalRoot, input.projectUnit.rootPath);
  if (!projectRootRes.ok) {
    return err({ code: "VERIFICATION_FAILED", languageId: PYTHON_LANGUAGE_ID, message: projectRootRes.error.message });
  }
  const projectRootAbs = projectRootRes.value;
  const { venvDirs, venvPythonExe } = collectVenvSearchDirs(
    projectRootAbs,
    boundary.canonicalRoot,
    input.envOverrides,
    platform,
  );
  const configRes = inspectPythonProjectConfig(boundary, input.projectUnit.rootPath);
  const sourceRoots = configRes.ok ? configRes.value.sourceRoots : input.projectUnit.sourceRoots;
  const mergedPythonPath = buildMergedPythonPath(boundary, sourceRoots, input.envOverrides?.PYTHONPATH);
  const envOverrides: Record<string, string> = {
    ...(input.envOverrides ?? {}),
    PYTHONDONTWRITEBYTECODE: "1",
    ...(mergedPythonPath !== null ? { PYTHONPATH: mergedPythonPath } : {}),
  };
  return ok({ boundary, projectRootAbs, venvDirs, venvPythonExe, envOverrides });
}

export async function collectPythonTypeDiagnostics(
  input: CollectTypeDiagnosticsInput,
  options?: PythonTypeCheckerOptions,
): Promise<Result<UnifiedDiagnosticsSnapshot, LanguagePortError>> {
  const runner = options?.processRunner ?? DEFAULT_PYTHON_PROCESS_RUNNER;
  const platform = options?.platform ?? process.platform;
  const preparedRes = prepareTypeCheckContext(input, platform);
  if (!preparedRes.ok) return preparedRes;
  const { boundary, projectRootAbs, venvDirs, venvPythonExe, envOverrides } = preparedRes.value;

  const tool = await probePythonTypeCheckerTool(runner, projectRootAbs, venvDirs, platform);
  if (tool === null) {
    return err({
      code: "TOOLCHAIN_UNAVAILABLE",
      languageId: PYTHON_LANGUAGE_ID,
      message: "Neither 'pyright' nor 'mypy' is installed or executable in this environment.",
    });
  }

  const runResult = await runner({
    command: tool.command,
    args: buildToolArgs(tool, venvPythonExe, platform),
    cwd: projectRootAbs,
    timeoutMs: input.timeoutMs,
    maxStdoutBytes: MAX_TYPECHECK_OUTPUT_BYTES,
    maxStderrBytes: MAX_TYPECHECK_OUTPUT_BYTES,
    envOverrides,
    extraAllowedEnvKeys: ["PYTHONPATH", "VIRTUAL_ENV"],
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (!runResult.ok) {
    return err({ code: "VERIFICATION_FAILED", languageId: PYTHON_LANGUAGE_ID, message: runResult.error.message });
  }
  if (runResult.value.timedOut || runResult.value.aborted) {
    return err({
      code: "VERIFICATION_FAILED",
      languageId: PYTHON_LANGUAGE_ID,
      message: `${tool.toolName} did not complete (${runResult.value.terminationReason}).`,
    });
  }

  const parsed = parseCheckerProcessOutput({
    tool,
    exitCode: runResult.value.exitCode,
    stdout: runResult.value.stdout,
    boundary,
    projectRootAbs,
  });
  if (!parsed.ok) return parsed;

  return ok({
    languageId: PYTHON_LANGUAGE_ID,
    projectId: input.projectUnit.projectId,
    analyzer: { name: tool.toolName, version: tool.version ?? "unknown" },
    summary: summarizeDiagnostics(parsed.value),
    diagnostics: parsed.value,
  });
}
