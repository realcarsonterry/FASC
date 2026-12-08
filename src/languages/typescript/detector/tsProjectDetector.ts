import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  compareProjectUnitIds,
  createLanguageId,
  createProjectRootPath,
  formatProjectUnitId,
  joinProjectRelativePath,
} from "../../../shared/languageId.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  LanguagePortError,
  ProjectDetectionBoundary,
  ProjectDetectorPort,
  ProjectUnitDescriptor,
} from "../../contracts/public.js";

const DEFAULT_TSCONFIG_FILENAME = "tsconfig.json";
const PACKAGE_MANIFEST_FILENAME = "package.json";
const MAX_DETECT_DEPTH = 4;
const MAX_DETECT_DIRS = 1_000;
const IGNORED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".venv",
  "venv",
  "target",
  "vendor",
  "__pycache__",
  "coverage",
  ".next",
  ".turbo",
  ".nuxt",
]);

function initTypeScriptLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

export const TYPESCRIPT_LANGUAGE_ID: LanguageId = initTypeScriptLanguageId();

function isReadableRegularFile(absolutePath: string): boolean {
  if (!fs.existsSync(absolutePath)) {
    return false;
  }
  try {
    const stats = fs.statSync(absolutePath);
    if (!stats.isFile()) return false;
    fs.accessSync(absolutePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function deriveProjectRootPath(configWorkspacePath: WorkspacePath): ProjectRootPath {
  const dir = path.posix.dirname(configWorkspacePath);
  if (dir === "." || dir === "") return ".";
  const parsed = createProjectRootPath(dir);
  return parsed.ok ? parsed.value : ".";
}

function probeManifestPath(
  boundary: WorkspaceBoundary,
  rootPath: ProjectRootPath,
): WorkspacePath | null {
  const joined = joinProjectRelativePath(rootPath, PACKAGE_MANIFEST_FILENAME);
  if (!joined.ok) return null;
  const resolved = boundary.resolveInside(joined.value);
  if (!resolved.ok) return null;
  return isReadableRegularFile(resolved.value.absolutePath) ? resolved.value.workspacePath : null;
}

function rootPackageDeclaresWorkspaces(boundary: WorkspaceBoundary): boolean {
  const resolved = boundary.resolveInside(PACKAGE_MANIFEST_FILENAME);
  if (!resolved.ok || !isReadableRegularFile(resolved.value.absolutePath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(resolved.value.absolutePath, "utf8")) as {
      workspaces?: unknown;
    };
    return Array.isArray(parsed.workspaces) || (typeof parsed.workspaces === "object" && parsed.workspaces !== null);
  } catch {
    return false;
  }
}

function buildDisplayName(rootPath: ProjectRootPath, variant: string | undefined): string {
  const location = rootPath === "." ? "root" : rootPath;
  return variant !== undefined ? `TypeScript (${location} [${variant}])` : `TypeScript (${location})`;
}

function makePortError(
  code: LanguagePortError["code"],
  message: string,
  causeCode?: string,
): LanguagePortError {
  return {
    code,
    languageId: TYPESCRIPT_LANGUAGE_ID,
    message,
    ...(causeCode !== undefined ? { causeCode } : {}),
  };
}

function buildUnitForConfig(
  wsBoundary: WorkspaceBoundary,
  configWorkspacePath: WorkspacePath,
): Result<ProjectUnitDescriptor, LanguagePortError> {
  const rootPath = deriveProjectRootPath(configWorkspacePath);
  const fileName = path.posix.basename(configWorkspacePath);
  const variant = fileName !== DEFAULT_TSCONFIG_FILENAME ? fileName : undefined;
  const projectIdResult = formatProjectUnitId({
    languageId: TYPESCRIPT_LANGUAGE_ID,
    rootPath,
    ...(variant !== undefined ? { variant } : {}),
  });
  if (!projectIdResult.ok) {
    return err(
      makePortError(
        "PROJECT_DETECTION_FAILED",
        projectIdResult.error.message,
        projectIdResult.error.code,
      ),
    );
  }
  return ok({
    projectId: projectIdResult.value,
    language: TYPESCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    displayName: buildDisplayName(rootPath, variant),
    rootPath,
    configFiles: [configWorkspacePath],
    sourceRoots: [rootPath],
    manifestPath: probeManifestPath(wsBoundary, rootPath),
    graphGranularity: "file",
  });
}

interface DirQueueItem {
  readonly dirAbs: string;
  readonly depth: number;
  readonly insideProject: boolean;
}

function enqueueChildDirs(
  wsBoundary: WorkspaceBoundary,
  current: DirQueueItem,
  entries: readonly fs.Dirent[],
  visitedDirs: Set<string>,
  queue: DirQueueItem[],
  insideProject: boolean,
): Result<void, LanguagePortError> {
  if (current.depth >= MAX_DETECT_DEPTH) return ok(undefined);
  for (const entry of entries) {
    if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (insideProject && (entry.name === "tests" || entry.name === "test" || entry.name === "fixtures")) {
      continue;
    }
    const resolved = wsBoundary.resolveInside(path.join(current.dirAbs, entry.name));
    if (!resolved.ok) {
      if (resolved.error.code === "SYMLINK_ESCAPE") {
        return err(makePortError("PROJECT_DETECTION_FAILED", resolved.error.message, "SYMLINK_ESCAPE"));
      }
      continue;
    }
    let isDir = false;
    try {
      isDir = fs.statSync(resolved.value.absolutePath).isDirectory();
    } catch {
      continue;
    }
    if (!isDir || visitedDirs.has(resolved.value.absolutePath)) continue;
    visitedDirs.add(resolved.value.absolutePath);
    queue.push({ dirAbs: resolved.value.absolutePath, depth: current.depth + 1, insideProject });
  }
  return ok(undefined);
}

function scanSubdirectoryTsProjects(
  wsBoundary: WorkspaceBoundary,
  seedUnits: readonly ProjectUnitDescriptor[],
): Result<readonly ProjectUnitDescriptor[], LanguagePortError> {
  const byId = new Map<string, ProjectUnitDescriptor>(seedUnits.map((u) => [u.projectId, u]));
  const visitedDirs = new Set<string>([wsBoundary.canonicalRoot]);
  const queue: DirQueueItem[] = [{ dirAbs: wsBoundary.canonicalRoot, depth: 0, insideProject: false }];
  let visitedCount = 0;

  while (queue.length > 0 && visitedCount < MAX_DETECT_DIRS) {
    const current = queue.shift();
    if (current === undefined) break;
    visitedCount += 1;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    let foundHere = false;
    if (current.depth > 0 && entries.some((entry) => entry.name === DEFAULT_TSCONFIG_FILENAME)) {
      const resolved = wsBoundary.resolveInside(path.join(current.dirAbs, DEFAULT_TSCONFIG_FILENAME));
      if (!resolved.ok && resolved.error.code === "SYMLINK_ESCAPE") {
        return err(makePortError("PROJECT_DETECTION_FAILED", resolved.error.message, "SYMLINK_ESCAPE"));
      }
      if (resolved.ok && isReadableRegularFile(resolved.value.absolutePath)) {
        const unit = buildUnitForConfig(wsBoundary, resolved.value.workspacePath);
        if (!unit.ok) return unit;
        byId.set(unit.value.projectId, unit.value);
        foundHere = true;
      }
    }

    const enqueued = enqueueChildDirs(
      wsBoundary,
      current,
      entries,
      visitedDirs,
      queue,
      current.insideProject || foundHere,
    );
    if (!enqueued.ok) return enqueued;
  }

  return ok([...byId.values()].sort((l, r) => compareProjectUnitIds(l.projectId, r.projectId)));
}

async function detectTypeScriptProjects(
  boundaryInput: ProjectDetectionBoundary,
): Promise<Result<readonly ProjectUnitDescriptor[], LanguagePortError>> {
  const wsBoundaryResult = createWorkspaceBoundary(boundaryInput.workspaceRootAbs);
  if (!wsBoundaryResult.ok) {
    return err(
      makePortError(
        "PROJECT_DETECTION_FAILED",
        wsBoundaryResult.error.message,
        wsBoundaryResult.error.code,
      ),
    );
  }
  const wsBoundary = wsBoundaryResult.value;
  if (boundaryInput.hints?.explicitConfigPath !== undefined) {
    const resolved = wsBoundary.resolveInside(boundaryInput.hints.explicitConfigPath);
    if (!resolved.ok) {
      return err(makePortError("INVALID_INPUT", resolved.error.message, resolved.error.code));
    }
    if (!isReadableRegularFile(resolved.value.absolutePath)) return ok([]);
    const unit = buildUnitForConfig(wsBoundary, resolved.value.workspacePath);
    return unit.ok ? ok([unit.value]) : unit;
  }

  const rootConfig = wsBoundary.resolveInside(DEFAULT_TSCONFIG_FILENAME);
  if (!rootConfig.ok) {
    return err(makePortError("INVALID_INPUT", rootConfig.error.message, rootConfig.error.code));
  }
  const seedUnits: ProjectUnitDescriptor[] = [];
  if (isReadableRegularFile(rootConfig.value.absolutePath)) {
    const unit = buildUnitForConfig(wsBoundary, rootConfig.value.workspacePath);
    if (!unit.ok) return unit;
    seedUnits.push(unit.value);
    if (!rootPackageDeclaresWorkspaces(wsBoundary)) {
      return ok(seedUnits);
    }
  }
  return scanSubdirectoryTsProjects(wsBoundary, seedUnits);
}

export function createTypeScriptProjectDetector(): ProjectDetectorPort {
  return {
    languageId: TYPESCRIPT_LANGUAGE_ID,
    executionTier: "tier0_static",
    detectProjects: (boundary) => detectTypeScriptProjects(boundary),
  };
}
