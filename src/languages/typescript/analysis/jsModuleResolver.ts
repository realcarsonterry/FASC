import fs from "node:fs";
import path from "node:path";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { JsModuleMode, ManagedJsProject, ManagedJsSourceFile } from "../runtime/managedJsProject.js";

export type ResolvedJsModuleTarget =
  | { readonly kind: "workspace"; readonly workspacePath: WorkspacePath }
  | { readonly kind: "external" }
  | { readonly kind: "unresolved" };

const JS_SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const DEFAULT_EXTENSION_CANDIDATES = [".js", ".cjs", ".mjs"] as const;
const NON_GRAPH_ASSET_EXTENSIONS = new Set([".json", ".node", ".wasm", ".css", ".svg"]);
const IGNORED_PATH_SEGMENTS = new Set([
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

function hasIgnoredSegment(workspacePath: WorkspacePath): boolean {
  return workspacePath.split("/").some((segment) => IGNORED_PATH_SEGMENTS.has(segment));
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

export function isLikelyInternalJsSpecifier(specifier: string): boolean {
  return isRelativeSpecifier(specifier) || specifier.startsWith("/") || specifier.startsWith("#");
}

function tryResolveExistingFile(
  project: ManagedJsProject,
  candidateAbs: string,
): ResolvedJsModuleTarget | null {
  const resolved = project.boundary.resolveInside(candidateAbs);
  if (!resolved.ok) return null;
  try {
    if (!fs.statSync(resolved.value.absolutePath).isFile()) return null;
  } catch {
    return null;
  }
  if (hasIgnoredSegment(resolved.value.workspacePath)) {
    return { kind: "external" };
  }
  const ext = path.extname(resolved.value.absolutePath).toLowerCase();
  if (NON_GRAPH_ASSET_EXTENSIONS.has(ext)) {
    return { kind: "external" };
  }
  if (project.fileByWorkspacePath.has(resolved.value.workspacePath)) {
    return { kind: "workspace", workspacePath: resolved.value.workspacePath };
  }
  if (JS_SOURCE_EXTENSIONS.has(ext) || ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") {
    return { kind: "workspace", workspacePath: resolved.value.workspacePath };
  }
  return { kind: "external" };
}

function tryResolveIndexFilesInDir(
  project: ManagedJsProject,
  dirAbs: string,
): ResolvedJsModuleTarget | null {
  const resolvedDir = project.boundary.resolveInside(dirAbs);
  if (!resolvedDir.ok) return null;
  try {
    if (!fs.statSync(resolvedDir.value.absolutePath).isDirectory()) return null;
  } catch {
    return null;
  }
  for (const ext of DEFAULT_EXTENSION_CANDIDATES) {
    const indexTarget = tryResolveExistingFile(
      project,
      path.join(resolvedDir.value.absolutePath, `index${ext}`),
    );
    if (indexTarget !== null) return indexTarget;
  }
  return null;
}

function tryResolveDirectoryPackageMain(
  project: ManagedJsProject,
  dirAbs: string,
): ResolvedJsModuleTarget | null {
  const pkgPath = path.join(dirAbs, "package.json");
  const resolvedPkg = project.boundary.resolveInside(pkgPath);
  if (!resolvedPkg.ok) return null;
  try {
    if (!fs.statSync(resolvedPkg.value.absolutePath).isFile()) return null;
    const parsed = JSON.parse(fs.readFileSync(resolvedPkg.value.absolutePath, "utf8")) as {
      readonly main?: unknown;
    };
    if (typeof parsed.main !== "string" || parsed.main.trim().length === 0) return null;
    const mainBase = path.resolve(dirAbs, parsed.main);
    const direct = tryResolveExistingFile(project, mainBase);
    if (direct !== null) return direct;
    for (const ext of DEFAULT_EXTENSION_CANDIDATES) {
      const withExt = tryResolveExistingFile(project, `${mainBase}${ext}`);
      if (withExt !== null) return withExt;
    }
    return tryResolveIndexFilesInDir(project, mainBase);
  } catch {
    return null;
  }
}

function tryResolveDirectoryIndex(
  project: ManagedJsProject,
  dirAbs: string,
): ResolvedJsModuleTarget | null {
  const resolvedDir = project.boundary.resolveInside(dirAbs);
  if (!resolvedDir.ok) return null;
  try {
    if (!fs.statSync(resolvedDir.value.absolutePath).isDirectory()) return null;
  } catch {
    return null;
  }
  const fromMain = tryResolveDirectoryPackageMain(project, resolvedDir.value.absolutePath);
  if (fromMain !== null) return fromMain;
  return tryResolveIndexFilesInDir(project, resolvedDir.value.absolutePath);
}

function allowsDefaultExtensions(
  moduleMode: JsModuleMode,
  form: "static" | "dynamic" | "require" | "re-export",
): boolean {
  if (form === "require") return true;
  return moduleMode === "commonjs";
}

export function resolveJsModuleSpecifier(
  project: ManagedJsProject,
  fromFile: ManagedJsSourceFile,
  specifier: string,
  form: "static" | "dynamic" | "require" | "re-export",
): ResolvedJsModuleTarget {
  if (specifier.startsWith("node:") || specifier.startsWith("data:") || specifier.startsWith("http:") || specifier.startsWith("https:")) {
    return { kind: "external" };
  }
  if (!isLikelyInternalJsSpecifier(specifier)) {
    return { kind: "external" };
  }
  if (specifier.startsWith("#") || specifier.startsWith("/")) {
    return { kind: "unresolved" };
  }

  const fromDir = path.dirname(fromFile.absolutePath);
  const baseAbs = path.resolve(fromDir, specifier);

  const exact = tryResolveExistingFile(project, baseAbs);
  if (exact !== null) return exact;

  if (!allowsDefaultExtensions(fromFile.moduleMode, form)) {
    return { kind: "unresolved" };
  }

  for (const ext of DEFAULT_EXTENSION_CANDIDATES) {
    const withExt = tryResolveExistingFile(project, `${baseAbs}${ext}`);
    if (withExt !== null) return withExt;
  }
  const jsonAsset = tryResolveExistingFile(project, `${baseAbs}.json`);
  if (jsonAsset !== null) return jsonAsset;

  const dirIndex = tryResolveDirectoryIndex(project, baseAbs);
  if (dirIndex !== null) return dirIndex;

  return { kind: "unresolved" };
}
