import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  compareProjectUnitIds,
  createProjectRootPath,
  formatProjectUnitId,
  joinProjectRelativePath,
} from "../../../shared/languageId.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  LanguagePortError,
  ProjectDetectionBoundary,
  ProjectDetectorPort,
  ProjectUnitDescriptor,
} from "../../contracts/public.js";
import { JAVASCRIPT_LANGUAGE_ID } from "../runtime/managedJsProject.js";

const PACKAGE_MANIFEST_FILENAME = "package.json";
const MAX_DETECT_DEPTH = 4;
const MAX_DETECT_DIRS = 1_000;
const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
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

export function isSupportedJsFileName(fileName: string): boolean {
  return JS_EXTENSIONS.has(path.posix.extname(fileName).toLowerCase());
}

function makePortError(
  code: LanguagePortError["code"],
  message: string,
  causeCode?: string,
): LanguagePortError {
  return {
    code,
    languageId: JAVASCRIPT_LANGUAGE_ID,
    message,
    ...(causeCode !== undefined ? { causeCode } : {}),
  };
}

function isReadableFile(absPath: string): boolean {
  try {
    if (!fs.statSync(absPath).isFile()) return false;
    fs.accessSync(absPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function toProjectRootPath(boundary: WorkspaceBoundary, dirAbs: string): ProjectRootPath {
  if (dirAbs === boundary.canonicalRoot) return ".";
  const rel = boundary.toWorkspacePath(dirAbs);
  if (!rel.ok) return ".";
  const parsed = createProjectRootPath(rel.value);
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
  return isReadableFile(resolved.value.absolutePath) ? resolved.value.workspacePath : null;
}

function buildJsUnit(
  boundary: WorkspaceBoundary,
  rootPath: ProjectRootPath,
): Result<ProjectUnitDescriptor, LanguagePortError> {
  const projectIdRes = formatProjectUnitId({
    languageId: JAVASCRIPT_LANGUAGE_ID,
    rootPath,
  });
  if (!projectIdRes.ok) {
    return err(
      makePortError("PROJECT_DETECTION_FAILED", projectIdRes.error.message, projectIdRes.error.code),
    );
  }
  const manifestPath = probeManifestPath(boundary, rootPath);
  const location = rootPath === "." ? "root" : rootPath;
  return ok({
    projectId: projectIdRes.value,
    language: JAVASCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    displayName: `JavaScript Read-Only Graph (${location})`,
    rootPath,
    configFiles: manifestPath !== null ? [manifestPath] : [],
    sourceRoots: [rootPath],
    manifestPath,
    graphGranularity: "file",
  });
}

interface ScanQueueItem {
  readonly dirAbs: string;
  readonly depth: number;
  readonly owningPackageRoot: ProjectRootPath;
  readonly ownerHasTsConfig: boolean;
}

const TS_TEST_HARNESS_DIRS = new Set(["test", "tests", "fixtures", "__tests__"]);
const JS_TEST_FILENAME_RE = /\.(test|spec)\.[cm]?js$/i;

function hasSubPackageManifest(
  boundary: WorkspaceBoundary,
  dirAbs: string,
): boolean {
  if (dirAbs === boundary.canonicalRoot) return false;
  const manifestAbs = path.join(dirAbs, PACKAGE_MANIFEST_FILENAME);
  const resolved = boundary.resolveInside(manifestAbs);
  return resolved.ok && isReadableFile(resolved.value.absolutePath);
}

function hasTsConfigInDir(boundary: WorkspaceBoundary, dirAbs: string): boolean {
  const resolved = boundary.resolveInside(path.join(dirAbs, "tsconfig.json"));
  return resolved.ok && isReadableFile(resolved.value.absolutePath);
}

function enqueueChildDir(
  boundary: WorkspaceBoundary,
  childAbs: string,
  depth: number,
  owningPackageRoot: ProjectRootPath,
  ownerHasTsConfig: boolean,
  visited: Set<string>,
  queue: ScanQueueItem[],
): Result<void, LanguagePortError> {
  const resolved = boundary.resolveInside(childAbs);
  if (!resolved.ok) {
    if (resolved.error.code === "SYMLINK_ESCAPE") {
      return err(makePortError("PROJECT_DETECTION_FAILED", resolved.error.message, "SYMLINK_ESCAPE"));
    }
    return ok(undefined);
  }
  let isDir = false;
  try {
    isDir = fs.statSync(resolved.value.absolutePath).isDirectory();
  } catch {
    return ok(undefined);
  }
  if (!isDir || visited.has(resolved.value.absolutePath)) return ok(undefined);
  visited.add(resolved.value.absolutePath);
  const isNewPkg = hasSubPackageManifest(boundary, resolved.value.absolutePath);
  const nextOwner = isNewPkg
    ? toProjectRootPath(boundary, resolved.value.absolutePath)
    : owningPackageRoot;
  const nextHasTsConfig = isNewPkg
    ? hasTsConfigInDir(boundary, resolved.value.absolutePath)
    : ownerHasTsConfig;
  queue.push({
    dirAbs: resolved.value.absolutePath,
    depth,
    owningPackageRoot: nextOwner,
    ownerHasTsConfig: nextHasTsConfig,
  });
  return ok(undefined);
}

function processScanEntry(
  boundary: WorkspaceBoundary,
  current: ScanQueueItem,
  entry: fs.Dirent,
  visited: Set<string>,
  queue: ScanQueueItem[],
  rootsWithJs: Set<ProjectRootPath>,
): Result<void, LanguagePortError> {
  if (IGNORED_SCAN_DIRS.has(entry.name)) return ok(undefined);
  if (current.ownerHasTsConfig && TS_TEST_HARNESS_DIRS.has(entry.name)) return ok(undefined);
  const entryAbs = path.join(current.dirAbs, entry.name);
  if (entry.isDirectory() || entry.isSymbolicLink()) {
    if (current.depth >= MAX_DETECT_DEPTH) return ok(undefined);
    return enqueueChildDir(
      boundary,
      entryAbs,
      current.depth + 1,
      current.owningPackageRoot,
      current.ownerHasTsConfig,
      visited,
      queue,
    );
  }
  if (!entry.isFile() || !isSupportedJsFileName(entry.name)) return ok(undefined);
  if (current.ownerHasTsConfig && JS_TEST_FILENAME_RE.test(entry.name)) return ok(undefined);
  const resolved = boundary.resolveInside(entryAbs);
  if (!resolved.ok) {
    return resolved.error.code === "SYMLINK_ESCAPE"
      ? err(makePortError("PROJECT_DETECTION_FAILED", resolved.error.message, "SYMLINK_ESCAPE"))
      : ok(undefined);
  }
  rootsWithJs.add(current.owningPackageRoot);
  return ok(undefined);
}

function scanJsProjectRoots(
  boundary: WorkspaceBoundary,
): Result<readonly ProjectRootPath[], LanguagePortError> {
  const rootsWithJs = new Set<ProjectRootPath>();
  const queue: ScanQueueItem[] = [
    {
      dirAbs: boundary.canonicalRoot,
      depth: 0,
      owningPackageRoot: ".",
      ownerHasTsConfig: hasTsConfigInDir(boundary, boundary.canonicalRoot),
    },
  ];
  const visited = new Set<string>([boundary.canonicalRoot]);
  let scannedDirs = 0;

  while (queue.length > 0 && scannedDirs < MAX_DETECT_DIRS) {
    const current = queue.shift();
    if (current === undefined) break;
    scannedDirs += 1;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((l, r) => (l.name < r.name ? -1 : l.name > r.name ? 1 : 0));

    for (const entry of entries) {
      const res = processScanEntry(boundary, current, entry, visited, queue, rootsWithJs);
      if (!res.ok) return res;
    }
  }

  return ok([...rootsWithJs]);
}

function isExplicitTsConfigHint(explicitConfigPath: WorkspacePath | undefined): boolean {
  if (explicitConfigPath === undefined) return false;
  const base = path.posix.basename(explicitConfigPath).toLowerCase();
  return base === "tsconfig.json" || (base.startsWith("tsconfig.") && base.endsWith(".json"));
}

export function createJavaScriptProjectDetector(): ProjectDetectorPort {
  return {
    languageId: JAVASCRIPT_LANGUAGE_ID,
    executionTier: "tier0_static",
    detectProjects(
      detectionBoundary: ProjectDetectionBoundary,
    ): Promise<Result<readonly ProjectUnitDescriptor[], LanguagePortError>> {
      if (isExplicitTsConfigHint(detectionBoundary.hints?.explicitConfigPath)) {
        return Promise.resolve(ok([]));
      }
      const boundaryRes = createWorkspaceBoundary(detectionBoundary.workspaceRootAbs);
      if (!boundaryRes.ok) {
        return Promise.resolve(
          err(
            makePortError(
              "PROJECT_DETECTION_FAILED",
              boundaryRes.error.message,
              boundaryRes.error.code,
            ),
          ),
        );
      }

      const rootsRes = scanJsProjectRoots(boundaryRes.value);
      if (!rootsRes.ok) return Promise.resolve(rootsRes);

      const units: ProjectUnitDescriptor[] = [];
      for (const rootPath of rootsRes.value) {
        const built = buildJsUnit(boundaryRes.value, rootPath);
        if (!built.ok) return Promise.resolve(built);
        units.push(built.value);
      }
      units.sort((l, r) => compareProjectUnitIds(l.projectId, r.projectId));
      return Promise.resolve(ok(units));
    },
  };
}
