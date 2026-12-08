import fs from "node:fs";
import path from "node:path";
import { resolveProjectRoot } from "../fs/projectRootResolver.js";
import { createWorkspaceBoundary } from "../fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../fs/workspaceBoundary.js";
import type { ProjectRootPath } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { runProcess } from "./runProcess.js";
import type {
  ProcessExecutionError,
  ProcessExecutionOutput,
  RunProcessOptions,
} from "./types.js";

export type CliProcessRunner = (
  options: RunProcessOptions,
) => Promise<Result<ProcessExecutionOutput, ProcessExecutionError>>;

export const DEFAULT_CLI_PROCESS_RUNNER: CliProcessRunner = (options) => runProcess(options);

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const PROBE_MAX_BYTES = 16 * 1024;
const DEFAULT_CLI_MAX_STDOUT = 2 * 1024 * 1024;
const DEFAULT_CLI_MAX_STDERR = 256 * 1024;
const WINDOWS_STUB_PATTERN = /windowsapps|microsoft store/i;

export function isReadableRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function isReadableFileOrDir(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() || stat.isDirectory();
  } catch {
    return false;
  }
}

export function resolveEffectiveSubprojectRoot(
  workspaceRootAbs: string,
  projectRootAbs: string,
  rootPath: ProjectRootPath,
): string {
  if (projectRootAbs !== workspaceRootAbs || rootPath === ".") {
    return projectRootAbs;
  }
  const resolved = resolveProjectRoot(workspaceRootAbs, rootPath);
  return resolved.ok ? resolved.value : projectRootAbs;
}

export function parseCliVersionLine(stdout: string, stderr: string): string | null {
  const combined = `${stdout}\n${stderr}`.trim();
  if (combined.length === 0 || WINDOWS_STUB_PATTERN.test(combined)) return null;
  const firstLine = combined.split(/\r?\n/)[0]?.trim() ?? "";
  if (firstLine.length === 0) return null;
  const match = /\b(?:version\s+)?v?(\d+\.\d+(?:\.\d+)?)\b/i.exec(firstLine);
  return match?.[1] ?? firstLine.slice(0, 48);
}

export async function probeCliCommandVersion(params: {
  readonly runner: CliProcessRunner;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly extraAllowedEnvKeys?: readonly string[];
}): Promise<string | null> {
  const res = await params.runner({
    command: params.command,
    args: params.args,
    cwd: params.cwd,
    timeoutMs: params.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    maxStdoutBytes: PROBE_MAX_BYTES,
    maxStderrBytes: PROBE_MAX_BYTES,
    ...(params.envOverrides !== undefined ? { envOverrides: params.envOverrides } : {}),
    ...(params.extraAllowedEnvKeys !== undefined
      ? { extraAllowedEnvKeys: params.extraAllowedEnvKeys }
      : {}),
  });
  if (!res.ok || res.value.timedOut || res.value.aborted || res.value.exitCode !== 0) {
    return null;
  }
  return parseCliVersionLine(res.value.stdout, res.value.stderr);
}

export async function runBoundedCliCommand(params: {
  readonly runner: CliProcessRunner;
  readonly toolLabel: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly extraAllowedEnvKeys?: readonly string[];
  readonly signal?: AbortSignal;
}): Promise<Result<ProcessExecutionOutput, string>> {
  const res = await params.runner({
    command: params.command,
    args: params.args,
    cwd: params.cwd,
    timeoutMs: params.timeoutMs,
    maxStdoutBytes: DEFAULT_CLI_MAX_STDOUT,
    maxStderrBytes: DEFAULT_CLI_MAX_STDERR,
    ...(params.envOverrides !== undefined ? { envOverrides: params.envOverrides } : {}),
    ...(params.extraAllowedEnvKeys !== undefined
      ? { extraAllowedEnvKeys: params.extraAllowedEnvKeys }
      : {}),
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
  });
  if (!res.ok) return err(res.error.message);
  if (res.value.timedOut || res.value.aborted) {
    const verb = res.value.timedOut ? "timed out" : "was aborted";
    return err(`${params.toolLabel} ${verb} after ${String(res.value.durationMs)}ms.`);
  }
  return ok(res.value);
}

export function normalizeCliPathToWorkspace(
  boundary: WorkspaceBoundary,
  baseDirAbs: string,
  rawPath: string,
): WorkspacePath | null {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return null;
  const absPath = path.isAbsolute(trimmed) ? trimmed : path.resolve(baseDirAbs, trimmed);
  const rel = boundary.toWorkspacePath(absPath);
  return rel.ok ? rel.value : null;
}

export function parseJsonDocumentSafely(
  raw: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

export function collectBoundaryNormalizedEntries<T>(params: {
  readonly rawEntries: readonly unknown[];
  readonly workspaceRootAbs: string;
  readonly toolLabel: string;
  readonly mapEntry: (
    raw: unknown,
    boundary: WorkspaceBoundary,
  ) => { readonly item: T | null; readonly droppedOutside: boolean };
}): { readonly items: readonly T[]; readonly limitations: readonly string[] } {
  const boundary = createWorkspaceBoundary(params.workspaceRootAbs);
  if (!boundary.ok) return { items: [], limitations: [boundary.error.message] };

  const items: T[] = [];
  let dropped = 0;
  for (const raw of params.rawEntries) {
    const mapped = params.mapEntry(raw, boundary.value);
    if (mapped.droppedOutside) dropped += 1;
    else if (mapped.item !== null) items.push(mapped.item);
  }
  const limitations =
    dropped > 0
      ? [`${params.toolLabel} reported ${String(dropped)} entry/entries outside workspace boundary (dropped).`]
      : [];
  return { items, limitations };
}

export function selectRelativeTargetFiles(params: {
  readonly targetFiles?: readonly WorkspacePath[];
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly extensionPattern?: RegExp;
}): { readonly skip: boolean; readonly relativeArgs: readonly string[] } {
  if (params.targetFiles === undefined) {
    return { skip: false, relativeArgs: ["."] };
  }
  const filtered =
    params.extensionPattern !== undefined
      ? params.targetFiles.filter((file) => params.extensionPattern?.test(file) === true)
      : params.targetFiles;
  if (filtered.length === 0) {
    return { skip: true, relativeArgs: [] };
  }
  const relativeArgs = filtered.map((file) => {
    const abs = path.resolve(params.workspaceRootAbs, file);
    return path.relative(params.projectRootAbs, abs).split(path.sep).join("/") || ".";
  });
  return { skip: false, relativeArgs };
}
