import fs from "node:fs";
import path from "node:path";
import { ts } from "ts-morph";
import { resolveProjectRoot } from "../../../platform/fs/projectRootResolver.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

function initJavaScriptLanguageId(): LanguageId {
  const parsed = createLanguageId("javascript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

export const JAVASCRIPT_LANGUAGE_ID: LanguageId = initJavaScriptLanguageId();

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set([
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
const MAX_JS_FILES = 10_000;
const MAX_SCAN_DEPTH = 20;

export type JsModuleMode = "esm" | "commonjs";

export interface ManagedJsSourceFile {
  readonly workspacePath: WorkspacePath;
  readonly absolutePath: string;
  readonly sourceText: string;
  readonly moduleMode: JsModuleMode;
  readonly sourceFile: ts.SourceFile;
}

export interface ManagedJsProject {
  readonly boundary: WorkspaceBoundary;
  readonly projectRootPath: ProjectRootPath;
  readonly projectRootAbs: string;
  readonly files: readonly ManagedJsSourceFile[];
  readonly fileByWorkspacePath: ReadonlyMap<WorkspacePath, ManagedJsSourceFile>;
  readonly truncated: boolean;
  readonly packageTypeByDir: ReadonlyMap<string, JsModuleMode>;
  isDisposed(): boolean;
  dispose(): void;
}

export interface JsProjectError {
  readonly code: "PATH_OUTSIDE_WORKSPACE" | "SYMLINK_ESCAPE" | "JS_PROJECT_INIT_FAILED";
  readonly message: string;
}

function readPackageTypeInDir(dirAbs: string): JsModuleMode | null {
  const pkgPath = path.join(dirAbs, "package.json");
  try {
    if (!fs.statSync(pkgPath).isFile()) return null;
    const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { readonly type?: unknown };
    if (raw.type === "module") return "esm";
    if (raw.type === "commonjs") return "commonjs";
    return "commonjs";
  } catch {
    return null;
  }
}

function resolveNearestPackageType(
  boundary: WorkspaceBoundary,
  fileDirAbs: string,
  cache: Map<string, JsModuleMode>,
): JsModuleMode {
  const visited: string[] = [];
  let cursor = fileDirAbs;
  let resolved: JsModuleMode = "commonjs";

  while (true) {
    const cached = cache.get(cursor);
    if (cached !== undefined) {
      resolved = cached;
      break;
    }
    visited.push(cursor);
    const declared = readPackageTypeInDir(cursor);
    if (declared !== null) {
      resolved = declared;
      break;
    }
    if (cursor === boundary.canonicalRoot) break;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    if (parent === boundary.canonicalRoot) {
      cursor = boundary.canonicalRoot;
      continue;
    }
    const inside = boundary.resolveInside(parent);
    if (!inside.ok) break;
    cursor = inside.value.absolutePath;
  }

  for (const dir of visited) {
    cache.set(dir, resolved);
  }
  return resolved;
}

function determineJsModuleMode(
  boundary: WorkspaceBoundary,
  absolutePath: string,
  packageTypeCache: Map<string, JsModuleMode>,
): JsModuleMode {
  const ext = path.extname(absolutePath).toLowerCase();
  if (ext === ".mjs") return "esm";
  if (ext === ".cjs") return "commonjs";
  return resolveNearestPackageType(boundary, path.dirname(absolutePath), packageTypeCache);
}

function hasSubPackageManifest(dirAbs: string, projectRootAbs: string): boolean {
  if (dirAbs === projectRootAbs) return false;
  try {
    return fs.statSync(path.join(dirAbs, "package.json")).isFile();
  } catch {
    return false;
  }
}

interface WalkState {
  readonly files: ManagedJsSourceFile[];
  readonly visitedDirs: Set<string>;
  readonly packageTypeCache: Map<string, JsModuleMode>;
  truncated: boolean;
}

function loadJsFile(
  boundary: WorkspaceBoundary,
  absPath: string,
  workspacePath: WorkspacePath,
  packageTypeCache: Map<string, JsModuleMode>,
): ManagedJsSourceFile | null {
  let sourceText: string;
  try {
    sourceText = fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
  const moduleMode = determineJsModuleMode(boundary, absPath, packageTypeCache);
  const sourceFile = ts.createSourceFile(
    absPath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  return { workspacePath, absolutePath: absPath, sourceText, moduleMode, sourceFile };
}

function processJsDirEntry(
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
  dirAbs: string,
  entry: fs.Dirent,
  depth: number,
  state: WalkState,
): Result<"continue" | "stop", JsProjectError> {
  if (IGNORED_DIRS.has(entry.name)) return ok("continue");
  const resolved = boundary.resolveInside(path.join(dirAbs, entry.name));
  if (!resolved.ok) {
    return resolved.error.code === "SYMLINK_ESCAPE"
      ? err({ code: "SYMLINK_ESCAPE", message: resolved.error.message })
      : ok("continue");
  }
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolved.value.absolutePath);
  } catch {
    return ok("continue");
  }
  if (stats.isDirectory()) {
    if (
      !state.visitedDirs.has(resolved.value.absolutePath) &&
      !hasSubPackageManifest(resolved.value.absolutePath, projectRootAbs)
    ) {
      state.visitedDirs.add(resolved.value.absolutePath);
      const child = walkJsDirectory(
        boundary,
        projectRootAbs,
        resolved.value.absolutePath,
        depth + 1,
        state,
      );
      if (!child.ok) return child;
    }
    return ok("continue");
  }
  if (!stats.isFile() || !JS_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
    return ok("continue");
  }
  if (state.files.length >= MAX_JS_FILES) {
    state.truncated = true;
    return ok("stop");
  }
  const loaded = loadJsFile(
    boundary,
    resolved.value.absolutePath,
    resolved.value.workspacePath,
    state.packageTypeCache,
  );
  if (loaded !== null) state.files.push(loaded);
  return ok("continue");
}

function walkJsDirectory(
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
  dirAbs: string,
  depth: number,
  state: WalkState,
): Result<void, JsProjectError> {
  if (depth > MAX_SCAN_DEPTH || state.files.length >= MAX_JS_FILES) {
    if (state.files.length >= MAX_JS_FILES) state.truncated = true;
    return ok(undefined);
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return ok(undefined);
  }
  entries.sort((l, r) => (l.name < r.name ? -1 : l.name > r.name ? 1 : 0));

  for (const entry of entries) {
    const res = processJsDirEntry(boundary, projectRootAbs, dirAbs, entry, depth, state);
    if (!res.ok) return res;
    if (res.value === "stop") return ok(undefined);
  }
  return ok(undefined);
}

export function openManagedJsProject(
  boundary: WorkspaceBoundary,
  projectRootPath: ProjectRootPath,
): Result<ManagedJsProject, JsProjectError> {
  const rootRes = resolveProjectRoot(boundary.canonicalRoot, projectRootPath);
  if (!rootRes.ok) {
    return err({ code: "PATH_OUTSIDE_WORKSPACE", message: rootRes.error.message });
  }
  const projectRootAbs = rootRes.value;
  const state: WalkState = {
    files: [],
    visitedDirs: new Set([projectRootAbs]),
    packageTypeCache: new Map(),
    truncated: false,
  };

  const walked = walkJsDirectory(boundary, projectRootAbs, projectRootAbs, 0, state);
  if (!walked.ok) return walked;

  state.files.sort((l, r) => compareWorkspacePaths(l.workspacePath, r.workspacePath));
  const fileByWorkspacePath = new Map<WorkspacePath, ManagedJsSourceFile>(
    state.files.map((item) => [item.workspacePath, item]),
  );

  let disposed = false;
  return ok({
    boundary,
    projectRootPath,
    projectRootAbs,
    files: state.files,
    fileByWorkspacePath,
    truncated: state.truncated,
    packageTypeByDir: state.packageTypeCache,
    isDisposed: () => disposed,
    dispose(): void {
      disposed = true;
    },
  });
}
