import fs from "node:fs";
import path from "node:path";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export const PYTHON_IGNORED_DIRS: readonly string[] = [
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".git",
  "build",
  "dist",
  "node_modules",
  ".tox",
  ".nox",
  ".eggs",
  "site-packages",
];

const IGNORED_DIR_SET: ReadonlySet<string> = new Set(PYTHON_IGNORED_DIRS);
const DEFAULT_MAX_VISITED_ENTRIES = 12_000;
const DEFAULT_MAX_SOURCE_FILES = 2_000;

export interface ScannedPythonFile {
  readonly workspacePath: WorkspacePath;
  readonly sourceText: string;
  readonly isTestFile: boolean;
}

export interface ScannedPythonFilesResult {
  readonly files: readonly ScannedPythonFile[];
  readonly truncated: boolean;
}

export interface ScanPythonFilesInput {
  readonly boundary: WorkspaceBoundary;
  readonly projectRootPath: ProjectRootPath;
  readonly maxVisitedEntries?: number;
  readonly maxSourceFiles?: number;
}

export interface PythonScanError {
  readonly code: "SYMLINK_ESCAPE" | "INVALID_UTF8_FILE" | "SCAN_IO_ERROR";
  readonly causeCode?: string;
  readonly message: string;
}

export function isIgnoredPythonDirName(dirName: string): boolean {
  return IGNORED_DIR_SET.has(dirName) || dirName.endsWith(".egg-info");
}

export function isPythonSourceFilePath(filePath: WorkspacePath): boolean {
  return filePath.endsWith(".py");
}

export function isPythonTestFilePath(
  filePath: WorkspacePath,
  projectRoot: ProjectRootPath = ".",
): boolean {
  let relativePath: string = filePath;
  if (projectRoot !== ".") {
    const prefix = `${projectRoot}/`;
    if (!relativePath.startsWith(prefix)) {
      return false;
    }
    relativePath = relativePath.slice(prefix.length);
  }
  const segments = relativePath.toLowerCase().split("/");
  const baseName = segments[segments.length - 1] ?? "";
  if (!baseName.endsWith(".py")) {
    return false;
  }
  const dirSegments = segments.slice(0, -1);
  if (dirSegments.some((seg) => seg === "tests" || seg === "test")) {
    return true;
  }
  return baseName === "conftest.py" || baseName.startsWith("test_") || baseName.endsWith("_test.py");
}

export function decodeStrictUtf8(
  rawBytes: Uint8Array,
  displayPath: WorkspacePath,
): Result<string, PythonScanError> {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    return ok(decoder.decode(rawBytes));
  } catch {
    return err({
      code: "INVALID_UTF8_FILE",
      message: `Python source file '${displayPath}' contains invalid UTF-8 byte sequences.`,
    });
  }
}

function readStrictUtf8File(
  absolutePath: string,
  workspacePath: WorkspacePath,
): Result<string, PythonScanError> {
  let rawBytes: Buffer;
  try {
    rawBytes = fs.readFileSync(absolutePath);
  } catch {
    return err({
      code: "SCAN_IO_ERROR",
      message: `Unable to read Python source file '${workspacePath}'.`,
    });
  }
  return decodeStrictUtf8(rawBytes, workspacePath);
}

interface ScanState {
  readonly boundary: WorkspaceBoundary;
  readonly projectRootPath: ProjectRootPath;
  readonly visitedDirs: Set<string>;
  readonly files: ScannedPythonFile[];
  readonly maxEntries: number;
  readonly maxFiles: number;
  visitedEntries: number;
  truncated: boolean;
}

function inspectAndEnqueueEntry(
  state: ScanState,
  entryAbs: string,
  queue: string[],
): Result<void, PythonScanError> {
  const resolved = state.boundary.resolveInside(entryAbs);
  if (!resolved.ok) {
    if (resolved.error.code === "SYMLINK_ESCAPE") {
      return err({
        code: "SYMLINK_ESCAPE",
        causeCode: "SYMLINK_ESCAPE",
        message: resolved.error.message,
      });
    }
    return ok(undefined);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved.value.absolutePath);
  } catch {
    return ok(undefined);
  }

  if (stat.isDirectory()) {
    if (!state.visitedDirs.has(resolved.value.absolutePath)) {
      state.visitedDirs.add(resolved.value.absolutePath);
      queue.push(resolved.value.absolutePath);
    }
    return ok(undefined);
  }

  if (!stat.isFile() || !isPythonSourceFilePath(resolved.value.workspacePath)) {
    return ok(undefined);
  }
  if (state.files.length >= state.maxFiles) {
    state.truncated = true;
    return ok(undefined);
  }

  const decoded = readStrictUtf8File(resolved.value.absolutePath, resolved.value.workspacePath);
  if (!decoded.ok) {
    return decoded;
  }

  state.files.push({
    workspacePath: resolved.value.workspacePath,
    sourceText: decoded.value,
    isTestFile: isPythonTestFilePath(resolved.value.workspacePath, state.projectRootPath),
  });
  return ok(undefined);
}

function shouldSkipScanEntry(entry: fs.Dirent): boolean {
  if (isIgnoredPythonDirName(entry.name)) return true;
  return !entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.endsWith(".py");
}

export function scanPythonSourceFilesWithMeta(
  input: ScanPythonFilesInput,
): Result<ScannedPythonFilesResult, PythonScanError> {
  const rootResult = resolveProjectRoot(input.boundary.canonicalRoot, input.projectRootPath);
  if (!rootResult.ok) {
    return err({
      code: rootResult.error.code === "SYMLINK_ESCAPE" ? "SYMLINK_ESCAPE" : "SCAN_IO_ERROR",
      causeCode: rootResult.error.code,
      message: rootResult.error.message,
    });
  }

  const state: ScanState = {
    boundary: input.boundary,
    projectRootPath: input.projectRootPath,
    visitedDirs: new Set([rootResult.value]),
    files: [],
    maxEntries: input.maxVisitedEntries ?? DEFAULT_MAX_VISITED_ENTRIES,
    maxFiles: input.maxSourceFiles ?? DEFAULT_MAX_SOURCE_FILES,
    visitedEntries: 0,
    truncated: false,
  };

  const queue: string[] = [rootResult.value];
  while (queue.length > 0 && state.visitedEntries < state.maxEntries) {
    const currentDir = queue.shift();
    if (currentDir === undefined) break;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      state.visitedEntries += 1;
      if (state.visitedEntries > state.maxEntries) {
        state.truncated = true;
        break;
      }
      if (shouldSkipScanEntry(entry)) continue;

      const entryAbs = path.join(currentDir, entry.name);
      const handled = inspectAndEnqueueEntry(state, entryAbs, queue);
      if (!handled.ok) return handled;
    }
  }
  if (queue.length > 0) {
    state.truncated = true;
  }

  state.files.sort((left, right) => compareWorkspacePaths(left.workspacePath, right.workspacePath));
  return ok({ files: state.files, truncated: state.truncated });
}

export function scanPythonSourceFiles(
  input: ScanPythonFilesInput,
): Result<readonly ScannedPythonFile[], PythonScanError> {
  const scanned = scanPythonSourceFilesWithMeta(input);
  return scanned.ok ? ok(scanned.value.files) : scanned;
}
