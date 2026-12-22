import fs from "node:fs";
import path from "node:path";
import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { isPathInsideProjectRoot } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { inspectManifestFingerprints } from "./stackFingerprints.js";
import { EXTENSION_LANGUAGE_RULES, STACK_SCAN_IGNORED_DIRS } from "./stackRules.js";
import type {
  LanguageDistributionEntry,
  StackFingerprintEntry,
  SupportLevel,
  WorkspaceError,
  WorkspaceStackInventory,
} from "./types.js";

const MAX_SCAN_DEPTH = 10;
const MAX_SCANNED_FILES = 15_000;
const MAX_SAMPLE_PATHS = 3;

interface LanguageCounter {
  readonly language: string;
  readonly displayName: string;
  controlledLanguageId: string | undefined;
  restrictedSupportLevel: "readonly_graph" | undefined;
  count: number;
  readonly samplePaths: WorkspacePath[];
}

interface WalkState {
  readonly counters: Map<string, LanguageCounter>;
  readonly frameworks: StackFingerprintEntry[];
  readonly unmanaged: Set<WorkspacePath>;
  totalFiles: number;
  truncated: boolean;
}

function resolveSupportLevelForPath(
  filePath: WorkspacePath,
  projects: readonly ProjectUnitDescriptor[],
): SupportLevel {
  const covering = projects.filter((unit) => isPathInsideProjectRoot(filePath, unit.rootPath));
  if (covering.length === 0) return "inventory_only";
  return covering.some((unit) => unit.language !== "javascript")
    ? "full_control_plane"
    : "readonly_graph";
}

function recordUnmanagedTopPath(
  filePath: WorkspacePath,
  projects: readonly ProjectUnitDescriptor[],
  unmanaged: Set<WorkspacePath>,
): void {
  if (projects.some((unit) => isPathInsideProjectRoot(filePath, unit.rootPath))) return;
  const firstSegment = filePath.split("/")[0] ?? filePath;
  const parsed = createWorkspacePath(firstSegment);
  if (parsed.ok) unmanaged.add(parsed.value);
}

function recordFileLanguage(baseName: string, workspacePath: WorkspacePath, state: WalkState): void {
  const ext = path.posix.extname(baseName).toLowerCase();
  const rule =
    EXTENSION_LANGUAGE_RULES[ext] ??
    (baseName === "Dockerfile" || baseName.startsWith("Dockerfile.")
      ? { id: "dockerfile", displayName: "Dockerfile" }
      : undefined);
  if (rule === undefined) return;
  let counter = state.counters.get(rule.id);
  if (counter === undefined) {
    counter = {
      language: rule.id,
      displayName: rule.displayName,
      controlledLanguageId: rule.controlledLanguageId,
      restrictedSupportLevel: "restrictedSupportLevel" in rule ? rule.restrictedSupportLevel : undefined,
      count: 0,
      samplePaths: [],
    };
    state.counters.set(rule.id, counter);
  } else if (counter.controlledLanguageId === undefined && rule.controlledLanguageId !== undefined) {
    counter.controlledLanguageId = rule.controlledLanguageId;
    counter.restrictedSupportLevel =
      "restrictedSupportLevel" in rule ? rule.restrictedSupportLevel : undefined;
  }
  counter.count += 1;
  if (counter.samplePaths.length < MAX_SAMPLE_PATHS) {
    counter.samplePaths.push(workspacePath);
  }
}

function processScannedEntry(
  boundary: WorkspaceBoundary,
  projects: readonly ProjectUnitDescriptor[],
  currentDirAbs: string,
  depth: number,
  entry: fs.Dirent,
  visitedDirs: Set<string>,
  queue: { readonly dirAbs: string; readonly depth: number }[],
  state: WalkState,
): Result<"continue" | "stop", WorkspaceError> {
  if (STACK_SCAN_IGNORED_DIRS.has(entry.name) || entry.name.endsWith(".egg-info")) {
    return ok("continue");
  }
  const resolved = boundary.resolveInside(path.join(currentDirAbs, entry.name));
  if (!resolved.ok) {
    if (resolved.error.code === "SYMLINK_ESCAPE") {
      return err({ code: "SYMLINK_ESCAPE", message: resolved.error.message });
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
    if (depth < MAX_SCAN_DEPTH && !visitedDirs.has(resolved.value.absolutePath)) {
      visitedDirs.add(resolved.value.absolutePath);
      queue.push({ dirAbs: resolved.value.absolutePath, depth: depth + 1 });
    }
    return ok("continue");
  }
  if (!stat.isFile()) return ok("continue");
  if (state.totalFiles >= MAX_SCANNED_FILES) {
    state.truncated = true;
    return ok("stop");
  }
  state.totalFiles += 1;
  const relPath = resolved.value.workspacePath;
  recordFileLanguage(entry.name, relPath, state);
  inspectManifestFingerprints(
    entry.name,
    resolved.value.absolutePath,
    relPath,
    resolveSupportLevelForPath(relPath, projects),
    state.frameworks,
  );
  recordUnmanagedTopPath(relPath, projects, state.unmanaged);
  return ok("continue");
}

function walkWorkspaceTree(
  boundary: WorkspaceBoundary,
  projects: readonly ProjectUnitDescriptor[],
  state: WalkState,
): Result<void, WorkspaceError> {
  const queue: { readonly dirAbs: string; readonly depth: number }[] = [
    { dirAbs: boundary.canonicalRoot, depth: 0 },
  ];
  const visitedDirs = new Set<string>([boundary.canonicalRoot]);

  while (queue.length > 0) {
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
      const outcome = processScannedEntry(
        boundary,
        projects,
        current.dirAbs,
        current.depth,
        entry,
        visitedDirs,
        queue,
        state,
      );
      if (!outcome.ok) return outcome;
      if (outcome.value === "stop") return ok(undefined);
    }
  }
  return ok(undefined);
}

export function scanWorkspaceStackInventory(
  boundary: WorkspaceBoundary,
  projects: readonly ProjectUnitDescriptor[],
): Result<WorkspaceStackInventory, WorkspaceError> {
  const state: WalkState = {
    counters: new Map(),
    frameworks: [],
    unmanaged: new Set(),
    totalFiles: 0,
    truncated: false,
  };
  const walked = walkWorkspaceTree(boundary, projects, state);
  if (!walked.ok) return walked;

  const controlledLangs = new Set<string>(projects.map((unit) => unit.language));
  const languages: LanguageDistributionEntry[] = [...state.counters.values()]
    .map((entry) => ({
      language: entry.language,
      displayName: entry.displayName,
      fileCount: entry.count,
      ratio: state.totalFiles > 0 ? Number((entry.count / state.totalFiles).toFixed(4)) : 0,
      supportLevel: (entry.controlledLanguageId !== undefined &&
      controlledLangs.has(entry.controlledLanguageId)
        ? (entry.restrictedSupportLevel ?? "full_control_plane")
        : "inventory_only") as SupportLevel,
      samplePaths: entry.samplePaths,
    }))
    .sort((l, r) =>
      r.fileCount !== l.fileCount ? r.fileCount - l.fileCount : l.language.localeCompare(r.language),
    );

  const frameworks = [...state.frameworks].sort((l, r) =>
    l.id !== r.id ? l.id.localeCompare(r.id) : compareWorkspacePaths(l.evidenceFile, r.evidenceFile),
  );
  const unmanagedPaths = [...state.unmanaged].sort(compareWorkspacePaths);
  const limitations: string[] = [
    "Stack inventory is Tier 0 static file/manifest scanning only; languages marked 'inventory_only' or 'readonly_graph' are not eligible for automated refactoring.",
  ];
  if (state.truncated) {
    limitations.push(
      `Stack inventory scan reached the file limit (${String(MAX_SCANNED_FILES)}); counts represent a bounded prefix.`,
    );
  }

  return ok({
    totalFiles: state.totalFiles,
    languages,
    frameworks,
    unmanagedPaths,
    truncated: state.truncated,
    limitations,
  });
}

export function inspectWorkspaceStackInventory(
  targetPath: string,
  projects: readonly ProjectUnitDescriptor[],
): Result<WorkspaceStackInventory, WorkspaceError> {
  const boundaryResult = createWorkspaceBoundary(targetPath);
  if (!boundaryResult.ok) {
    const code =
      boundaryResult.error.code === "WORKSPACE_ROOT_NOT_FOUND" ||
      boundaryResult.error.code === "WORKSPACE_ROOT_NOT_DIRECTORY" ||
      boundaryResult.error.code === "SYMLINK_ESCAPE"
        ? boundaryResult.error.code
        : "WORKSPACE_IO_ERROR";
    return err({ code, message: boundaryResult.error.message });
  }
  return scanWorkspaceStackInventory(boundaryResult.value, projects);
}
