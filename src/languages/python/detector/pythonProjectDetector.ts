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
import {
  PYTHON_CONFIG_FILENAMES,
  PYTHON_LANGUAGE_ID,
  derivePythonRootPathFromConfig,
  inspectPythonProjectConfig,
} from "../runtime/pythonConfigParser.js";
import { isIgnoredPythonDirName } from "../runtime/pythonFileScanner.js";

const PYTHON_CONFIG_NAME_SET: ReadonlySet<string> = new Set(PYTHON_CONFIG_FILENAMES);
const MAX_DETECT_DEPTH = 4;
const MAX_DETECT_DIRS = 1_000;

function makePortError(
  code: LanguagePortError["code"],
  message: string,
  causeCode?: string,
): LanguagePortError {
  return {
    code,
    languageId: PYTHON_LANGUAGE_ID,
    message,
    ...(causeCode !== undefined ? { causeCode } : {}),
  };
}

function buildDisplayName(rootPath: ProjectRootPath, projectName: string | null): string {
  const location = rootPath === "." ? "root" : rootPath;
  return projectName !== null ? `Python (${projectName} @ ${location})` : `Python (${location})`;
}

function buildDegradedPyprojectUnit(
  rootPath: ProjectRootPath,
): Result<ProjectUnitDescriptor, LanguagePortError> {
  const projectIdResult = formatProjectUnitId({
    languageId: PYTHON_LANGUAGE_ID,
    rootPath,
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
  const joined = joinProjectRelativePath(rootPath, "pyproject.toml");
  const configFiles: readonly WorkspacePath[] = joined.ok ? [joined.value] : [];
  return ok({
    projectId: projectIdResult.value,
    language: PYTHON_LANGUAGE_ID,
    ecosystem: "python",
    displayName: buildDisplayName(rootPath, null),
    rootPath,
    configFiles,
    sourceRoots: [rootPath],
    manifestPath: configFiles[0] ?? null,
    graphGranularity: "file",
  });
}

function buildUnitFromRoot(
  boundary: WorkspaceBoundary,
  rootPath: ProjectRootPath,
): Result<ProjectUnitDescriptor | null, LanguagePortError> {
  const inspected = inspectPythonProjectConfig(boundary, rootPath);
  if (!inspected.ok) {
    if (inspected.error.code === "INVALID_PYPROJECT_TOML") {
      return buildDegradedPyprojectUnit(rootPath);
    }
    return err(
      makePortError(
        "PROJECT_DETECTION_FAILED",
        inspected.error.message,
        inspected.error.causeCode,
      ),
    );
  }
  const config = inspected.value;
  if (config.configFiles.length === 0) {
    return ok(null);
  }
  const projectIdResult = formatProjectUnitId({
    languageId: PYTHON_LANGUAGE_ID,
    rootPath,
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
    language: PYTHON_LANGUAGE_ID,
    ecosystem: "python",
    displayName: buildDisplayName(rootPath, config.pyproject?.projectName ?? null),
    rootPath,
    configFiles: config.configFiles,
    sourceRoots: config.sourceRoots,
    manifestPath: config.manifestPath,
    graphGranularity: "file",
  });
}

function detectExplicitPythonConfig(
  boundary: WorkspaceBoundary,
  explicitConfigPath: WorkspacePath,
): Result<readonly ProjectUnitDescriptor[], LanguagePortError> {
  const baseName = path.posix.basename(explicitConfigPath);
  if (!PYTHON_CONFIG_NAME_SET.has(baseName)) {
    return ok([]);
  }
  const resolved = boundary.resolveInside(explicitConfigPath);
  if (!resolved.ok) {
    return err(makePortError("INVALID_INPUT", resolved.error.message, resolved.error.code));
  }
  const rootPath = derivePythonRootPathFromConfig(resolved.value.workspacePath);
  const unitResult = buildUnitFromRoot(boundary, rootPath);
  if (!unitResult.ok) return unitResult;
  return ok(unitResult.value !== null ? [unitResult.value] : []);
}

interface DirQueueItem {
  readonly dirAbs: string;
  readonly rootPath: ProjectRootPath;
  readonly depth: number;
  readonly insideDetectedProject: boolean;
}

function hasAnyPythonMarker(entries: readonly fs.Dirent[], requirePyprojectOnly: boolean): boolean {
  for (const entry of entries) {
    if (requirePyprojectOnly) {
      if (entry.name === "pyproject.toml") return true;
    } else if (PYTHON_CONFIG_NAME_SET.has(entry.name)) {
      return true;
    }
  }
  return false;
}

function shouldSkipDetectorEntry(entry: fs.Dirent, insideProject: boolean): boolean {
  if (isIgnoredPythonDirName(entry.name)) return true;
  if (!entry.isDirectory() && !entry.isSymbolicLink()) return true;
  return insideProject && (entry.name === "tests" || entry.name === "test" || entry.name === "docs");
}

function enqueueChildDirectories(
  boundary: WorkspaceBoundary,
  item: DirQueueItem,
  entries: readonly fs.Dirent[],
  visitedDirs: Set<string>,
  queue: DirQueueItem[],
  insideProject: boolean,
): Result<void, LanguagePortError> {
  if (item.depth >= MAX_DETECT_DEPTH) return ok(undefined);

  for (const entry of entries) {
    if (shouldSkipDetectorEntry(entry, insideProject)) continue;

    const childAbs = path.join(item.dirAbs, entry.name);
    const resolved = boundary.resolveInside(childAbs);
    if (!resolved.ok) {
      if (resolved.error.code === "SYMLINK_ESCAPE") {
        return err(
          makePortError("PROJECT_DETECTION_FAILED", resolved.error.message, "SYMLINK_ESCAPE"),
        );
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
    const childRoot = createProjectRootPath(resolved.value.workspacePath);
    if (childRoot.ok) {
      queue.push({
        dirAbs: resolved.value.absolutePath,
        rootPath: childRoot.value,
        depth: item.depth + 1,
        insideDetectedProject: insideProject,
      });
    }
  }
  return ok(undefined);
}

async function detectPythonProjects(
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
  const boundary = wsBoundaryResult.value;
  if (boundaryInput.hints?.explicitConfigPath !== undefined) {
    return detectExplicitPythonConfig(boundary, boundaryInput.hints.explicitConfigPath);
  }

  const visitedDirs = new Set<string>([boundary.canonicalRoot]);
  const queue: DirQueueItem[] = [
    { dirAbs: boundary.canonicalRoot, rootPath: ".", depth: 0, insideDetectedProject: false },
  ];
  const discoveredByRoot = new Map<ProjectRootPath, ProjectUnitDescriptor>();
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
    if (hasAnyPythonMarker(entries, current.insideDetectedProject)) {
      const unitResult = buildUnitFromRoot(boundary, current.rootPath);
      if (!unitResult.ok) return unitResult;
      if (unitResult.value !== null) {
        discoveredByRoot.set(current.rootPath, unitResult.value);
        foundHere = true;
      }
    }

    const enqueued = enqueueChildDirectories(
      boundary,
      current,
      entries,
      visitedDirs,
      queue,
      current.insideDetectedProject || foundHere,
    );
    if (!enqueued.ok) return enqueued;
  }

  const units = [...discoveredByRoot.values()].sort((left, right) =>
    compareProjectUnitIds(left.projectId, right.projectId),
  );
  return ok(units);
}

export function createPythonProjectDetector(): ProjectDetectorPort {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    executionTier: "tier0_static",
    detectProjects: (boundary) => detectPythonProjects(boundary),
  };
}
