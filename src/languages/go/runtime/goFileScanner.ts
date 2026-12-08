import fs from "node:fs";
import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { LanguagePortError } from "../../contracts/public.js";
import { makeGoError } from "./goModParser.js";

export const GO_IGNORED_SCAN_DIRS: readonly string[] = [
  ".git",
  "vendor",
  "testdata",
  "node_modules",
  ".venv",
  "venv",
  "dist",
  "build",
  "target",
];

const IGNORED_DIR_SET = new Set<string>(GO_IGNORED_SCAN_DIRS);
const MAX_SCAN_DEPTH = 14;
const MAX_GO_FILES = 5_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export interface ScannedGoFile {
  readonly workspacePath: WorkspacePath;
  readonly absolutePath: string;
  readonly content: string;
  readonly isTestFile: boolean;
  readonly packageDir: ProjectRootPath;
}

export function isGoSourceFilePath(filePath: WorkspacePath): boolean {
  return filePath.endsWith(".go");
}

export function isGoTestFilePath(filePath: WorkspacePath): boolean {
  return filePath.endsWith("_test.go");
}

export function getGoPackageDir(filePath: WorkspacePath): ProjectRootPath {
  const slashIdx = filePath.lastIndexOf("/");
  return (slashIdx > 0 ? filePath.slice(0, slashIdx) : ".") as ProjectRootPath;
}

function shouldSkipGoDirEntry(name: string): boolean {
  return (
    IGNORED_DIR_SET.has(name) ||
    name.startsWith(".") ||
    name.startsWith("_")
  );
}

function readStrictUtf8File(
  absPath: string,
  workspacePath: WorkspacePath,
): Result<string, LanguagePortError> {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
      return err(
        makeGoError("ANALYSIS_FAILED", `Go source file '${workspacePath}' exceeds size limit or is not a file.`),
      );
    }
    const bytes = fs.readFileSync(absPath);
    return ok(STRICT_UTF8_DECODER.decode(bytes));
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return err(
      makeGoError("ANALYSIS_FAILED", `Failed to decode Go source file '${workspacePath}' as UTF-8: ${detail}`),
    );
  }
}

interface ScanQueueItem {
  readonly dirAbs: string;
  readonly depth: number;
}

function processDirEntry(
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
  current: ScanQueueItem,
  entry: fs.Dirent,
  visitedDirs: Set<string>,
  queue: ScanQueueItem[],
  out: ScannedGoFile[],
): Result<"continue" | "truncated", LanguagePortError> {
  const fullPath = path.join(current.dirAbs, entry.name);
  const isNestedModule =
    entry.isDirectory() &&
    current.dirAbs !== projectRootAbs &&
    fs.existsSync(path.join(fullPath, "go.mod"));
  if (shouldSkipGoDirEntry(entry.name) || isNestedModule) {
    return ok("continue");
  }

  const resolved = boundary.resolveInside(fullPath);
  if (!resolved.ok) {
    if (resolved.error.code === "SYMLINK_ESCAPE") {
      return err(makeGoError("ANALYSIS_FAILED", resolved.error.message, "SYMLINK_ESCAPE"));
    }
    return ok("continue");
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved.value.absolutePath);
  } catch {
    return ok("continue");
  }

  if (stat.isDirectory()) {
    if (current.depth < MAX_SCAN_DEPTH && !visitedDirs.has(resolved.value.absolutePath)) {
      visitedDirs.add(resolved.value.absolutePath);
      queue.push({ dirAbs: resolved.value.absolutePath, depth: current.depth + 1 });
    }
    return ok("continue");
  }

  if (!stat.isFile() || !isGoSourceFilePath(resolved.value.workspacePath)) {
    return ok("continue");
  }
  if (out.length >= MAX_GO_FILES) {
    return ok("truncated");
  }

  const contentRes = readStrictUtf8File(resolved.value.absolutePath, resolved.value.workspacePath);
  if (!contentRes.ok) return contentRes;

  const wp = resolved.value.workspacePath;
  out.push({
    workspacePath: wp,
    absolutePath: resolved.value.absolutePath,
    content: contentRes.value,
    isTestFile: isGoTestFilePath(wp),
    packageDir: getGoPackageDir(wp),
  });
  return ok("continue");
}

export function scanGoProjectFiles(
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
): Result<{ readonly files: readonly ScannedGoFile[]; readonly truncated: boolean }, LanguagePortError> {
  const files: ScannedGoFile[] = [];
  const queue: ScanQueueItem[] = [{ dirAbs: projectRootAbs, depth: 0 }];
  const visitedDirs = new Set<string>([projectRootAbs]);
  let truncated = false;

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    for (const entry of entries) {
      const step = processDirEntry(
        boundary,
        projectRootAbs,
        current,
        entry,
        visitedDirs,
        queue,
        files,
      );
      if (!step.ok) return step;
      if (step.value === "truncated") {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }

  files.sort((left, right) => compareWorkspacePaths(left.workspacePath, right.workspacePath));
  return ok({ files, truncated });
}
