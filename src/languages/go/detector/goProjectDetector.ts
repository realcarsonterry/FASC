import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  compareProjectUnitIds,
  formatProjectUnitId,
} from "../../../shared/languageId.js";
import type { ProjectRootPath, ProjectUnitId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  LanguagePortError,
  ProjectDetectionBoundary,
  ProjectDetectorPort,
  ProjectUnitDescriptor,
} from "../../contracts/public.js";
import { GO_IGNORED_SCAN_DIRS } from "../runtime/goFileScanner.js";
import {
  GO_LANGUAGE_ID,
  inspectGoProjectConfig,
  makeGoError,
} from "../runtime/goModParser.js";

const IGNORED_DIRS = new Set<string>(GO_IGNORED_SCAN_DIRS);
const MAX_DETECT_DEPTH = 6;
const MAX_DETECTED_MODULES = 64;

function toProjectUnitDescriptor(
  rootPath: ProjectRootPath,
  manifestPath: WorkspacePath,
  displayName: string,
): ProjectUnitDescriptor {
  const formatted = formatProjectUnitId({ languageId: GO_LANGUAGE_ID, rootPath });
  const projectId = (formatted.ok ? formatted.value : `${GO_LANGUAGE_ID}:${rootPath}`) as ProjectUnitId;
  return {
    projectId,
    language: GO_LANGUAGE_ID,
    ecosystem: "go",
    displayName,
    rootPath,
    configFiles: [manifestPath],
    sourceRoots: [rootPath],
    manifestPath,
    graphGranularity: "package",
  };
}

function detectExplicitGoMod(
  boundary: WorkspaceBoundary,
  explicitConfigPath: WorkspacePath,
): Result<readonly ProjectUnitDescriptor[], LanguagePortError> {
  const baseName = path.posix.basename(explicitConfigPath);
  if (baseName !== "go.mod") {
    return ok([]);
  }
  const slashIdx = explicitConfigPath.lastIndexOf("/");
  const rootPath = (slashIdx > 0 ? explicitConfigPath.slice(0, slashIdx) : ".") as ProjectRootPath;
  const info = inspectGoProjectConfig(boundary, rootPath);
  if (!info.ok) {
    return err(info.error);
  }
  return ok([
    toProjectUnitDescriptor(rootPath, info.value.manifestPath, info.value.displayName),
  ]);
}

function resolveFallbackDisplayName(rootPath: ProjectRootPath, workspaceName: string): string {
  if (rootPath === ".") return workspaceName;
  const parts = rootPath.split("/");
  return parts[parts.length - 1] ?? workspaceName;
}

interface DirQueueItem {
  readonly dirAbs: string;
  readonly rootPath: ProjectRootPath;
  readonly depth: number;
}

function tryCollectGoModInDir(
  boundary: WorkspaceBoundary,
  current: DirQueueItem,
  workspaceName: string,
  seenRoots: Set<string>,
  found: ProjectUnitDescriptor[],
): Result<void, LanguagePortError> {
  const goModPath = path.join(current.dirAbs, "go.mod");
  if (!fs.existsSync(goModPath) || seenRoots.has(current.rootPath)) {
    return ok(undefined);
  }
  const resolvedMod = boundary.resolveInside(goModPath);
  if (!resolvedMod.ok) {
    return resolvedMod.error.code === "SYMLINK_ESCAPE"
      ? err(makeGoError("PROJECT_DETECTION_FAILED", resolvedMod.error.message, "SYMLINK_ESCAPE"))
      : ok(undefined);
  }
  seenRoots.add(current.rootPath);
  const parsed = inspectGoProjectConfig(boundary, current.rootPath);
  const displayName = parsed.ok
    ? parsed.value.displayName
    : resolveFallbackDisplayName(current.rootPath, workspaceName);
  found.push(toProjectUnitDescriptor(current.rootPath, resolvedMod.value.workspacePath, displayName));
  return ok(undefined);
}

function enqueueChildDirs(
  boundary: WorkspaceBoundary,
  current: DirQueueItem,
  visitedDirs: Set<string>,
  queue: DirQueueItem[],
): Result<void, LanguagePortError> {
  if (current.depth >= MAX_DETECT_DEPTH) return ok(undefined);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(current.dirAbs, { withFileTypes: true });
  } catch {
    return ok(undefined);
  }
  entries.sort((l, r) => (l.name < r.name ? -1 : l.name > r.name ? 1 : 0));

  for (const entry of entries) {
    if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) {
      continue;
    }
    const resolved = boundary.resolveInside(path.join(current.dirAbs, entry.name));
    if (!resolved.ok) {
      if (resolved.error.code === "SYMLINK_ESCAPE") {
        return err(makeGoError("PROJECT_DETECTION_FAILED", resolved.error.message, "SYMLINK_ESCAPE"));
      }
      continue;
    }
    if (visitedDirs.has(resolved.value.absolutePath)) continue;
    visitedDirs.add(resolved.value.absolutePath);
    queue.push({
      dirAbs: resolved.value.absolutePath,
      rootPath: resolved.value.workspacePath,
      depth: current.depth + 1,
    });
  }
  return ok(undefined);
}

function scanGoModDirectories(
  boundary: WorkspaceBoundary,
): Result<readonly ProjectUnitDescriptor[], LanguagePortError> {
  const found: ProjectUnitDescriptor[] = [];
  const seenRoots = new Set<string>();
  const queue: DirQueueItem[] = [{ dirAbs: boundary.canonicalRoot, rootPath: ".", depth: 0 }];
  const visitedDirs = new Set<string>([boundary.canonicalRoot]);
  const workspaceName = path.basename(boundary.canonicalRoot) || "go-module";

  while (queue.length > 0 && found.length < MAX_DETECTED_MODULES) {
    const current = queue.shift();
    if (current === undefined) break;

    const collected = tryCollectGoModInDir(boundary, current, workspaceName, seenRoots, found);
    if (!collected.ok) return collected;

    const enqueued = enqueueChildDirs(boundary, current, visitedDirs, queue);
    if (!enqueued.ok) return enqueued;
  }

  found.sort((left, right) => compareProjectUnitIds(left.projectId, right.projectId));
  return ok(found);
}

export function createGoProjectDetector(): ProjectDetectorPort {
  return {
    languageId: GO_LANGUAGE_ID,
    executionTier: "tier0_static",
    async detectProjects(
      boundaryInput: ProjectDetectionBoundary,
    ): Promise<Result<readonly ProjectUnitDescriptor[], LanguagePortError>> {
      const boundaryRes = createWorkspaceBoundary(boundaryInput.workspaceRootAbs);
      if (!boundaryRes.ok) {
        return err(
          makeGoError(
            "PROJECT_DETECTION_FAILED",
            boundaryRes.error.message,
            boundaryRes.error.code,
          ),
        );
      }

      const explicit = boundaryInput.hints?.explicitConfigPath;
      if (explicit !== undefined) {
        return detectExplicitGoMod(boundaryRes.value, explicit);
      }
      return scanGoModDirectories(boundaryRes.value);
    },
  };
}
