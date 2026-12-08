import fs from "node:fs";
import path from "node:path";
import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { isPathInsideProjectRoot } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ContractAsset, ContractError } from "./domain/contractTypes.js";
import { parseOpenApiContract } from "./parsers/openApiParser.js";
import { parseProtobufContract } from "./parsers/protobufParser.js";
import { parseSqlSchemaContract } from "./parsers/sqlSchemaParser.js";

const MAX_SCAN_DEPTH = 10;
const MAX_SCANNED_FILES = 15_000;
const MAX_CONTRACT_BYTES = 1024 * 1024;
const MAX_SOURCE_BYTES = 512 * 1024;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "dist",
  "build",
  "target",
  "vendor",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".next",
  ".turbo",
  "coverage",
]);

const SOURCE_SCAN_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".java",
  ".kt",
  ".rs",
  ".cs",
  ".php",
]);

export interface ScannedProjectSourceFile {
  readonly projectUnit: ProjectUnitDescriptor;
  readonly workspacePath: WorkspacePath;
  readonly absolutePath: string;
}

export interface ContractWorkspaceScanResult {
  readonly assets: readonly ContractAsset[];
  readonly projectSources: readonly ScannedProjectSourceFile[];
  readonly truncated: boolean;
}

export function readBoundedTextFile(absPath: string, maxBytes = MAX_SOURCE_BYTES): string | null {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function tryParseContractAsset(filePath: WorkspacePath, absPath: string): ContractAsset | null {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext === ".yaml" || ext === ".yml" || ext === ".json") {
    const content = readBoundedTextFile(absPath, MAX_CONTRACT_BYTES);
    return content !== null ? parseOpenApiContract(filePath, content) : null;
  }
  if (ext === ".proto") {
    const content = readBoundedTextFile(absPath, MAX_CONTRACT_BYTES);
    return content !== null ? parseProtobufContract(filePath, content) : null;
  }
  if (ext === ".sql") {
    const content = readBoundedTextFile(absPath, MAX_CONTRACT_BYTES);
    return content !== null ? parseSqlSchemaContract(filePath, content) : null;
  }
  return null;
}

function matchOwningProject(
  filePath: WorkspacePath,
  projects: readonly ProjectUnitDescriptor[],
): ProjectUnitDescriptor | null {
  let best: ProjectUnitDescriptor | null = null;
  for (const unit of projects) {
    if (!isPathInsideProjectRoot(filePath, unit.rootPath)) continue;
    if (best === null || unit.rootPath.length > best.rootPath.length) {
      best = unit;
    }
  }
  return best;
}

interface ScanAccumulator {
  readonly assets: ContractAsset[];
  readonly projectSources: ScannedProjectSourceFile[];
  totalFiles: number;
  truncated: boolean;
}

interface DirWorkItem {
  readonly dirAbs: string;
  readonly depth: number;
}

function visitFileEntry(
  relPath: WorkspacePath,
  absPath: string,
  projects: readonly ProjectUnitDescriptor[],
  acc: ScanAccumulator,
): void {
  const contractAsset = tryParseContractAsset(relPath, absPath);
  if (contractAsset !== null) {
    acc.assets.push(contractAsset);
    return;
  }
  const ext = path.posix.extname(relPath).toLowerCase();
  if (!SOURCE_SCAN_EXTENSIONS.has(ext)) return;
  const owner = matchOwningProject(relPath, projects);
  if (owner !== null) {
    acc.projectSources.push({ projectUnit: owner, workspacePath: relPath, absolutePath: absPath });
  }
}

function processEntry(
  boundary: WorkspaceBoundary,
  projects: readonly ProjectUnitDescriptor[],
  current: DirWorkItem,
  entry: fs.Dirent,
  visitedDirs: Set<string>,
  queue: DirWorkItem[],
  acc: ScanAccumulator,
): Result<"continue" | "stop", ContractError> {
  if (IGNORED_DIRS.has(entry.name) || entry.name.endsWith(".egg-info")) {
    return ok("continue");
  }
  const resolved = boundary.resolveInside(path.join(current.dirAbs, entry.name));
  if (!resolved.ok) {
    return resolved.error.code === "SYMLINK_ESCAPE"
      ? err({ code: "SYMLINK_ESCAPE", message: resolved.error.message })
      : ok("continue");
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
  if (!stat.isFile()) return ok("continue");
  if (acc.totalFiles >= MAX_SCANNED_FILES) {
    acc.truncated = true;
    return ok("stop");
  }
  acc.totalFiles += 1;
  visitFileEntry(resolved.value.workspacePath, resolved.value.absolutePath, projects, acc);
  return ok("continue");
}

export function scanContractWorkspaceFiles(
  boundary: WorkspaceBoundary,
  projects: readonly ProjectUnitDescriptor[],
): Result<ContractWorkspaceScanResult, ContractError> {
  const acc: ScanAccumulator = { assets: [], projectSources: [], totalFiles: 0, truncated: false };
  const queue: DirWorkItem[] = [{ dirAbs: boundary.canonicalRoot, depth: 0 }];
  const visitedDirs = new Set<string>([boundary.canonicalRoot]);

  while (queue.length > 0 && !acc.truncated) {
    const current = queue.shift();
    if (current === undefined) break;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((l, r) => (l.name < r.name ? -1 : l.name > r.name ? 1 : 0));

    for (const entry of entries) {
      const outcome = processEntry(boundary, projects, current, entry, visitedDirs, queue, acc);
      if (!outcome.ok) return outcome;
      if (outcome.value === "stop") break;
    }
  }

  acc.assets.sort((l, r) => compareWorkspacePaths(l.path, r.path));
  acc.projectSources.sort((l, r) => compareWorkspacePaths(l.workspacePath, r.workspacePath));
  return ok({ assets: acc.assets, projectSources: acc.projectSources, truncated: acc.truncated });
}
