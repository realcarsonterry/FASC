import fs from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  createLanguageId,
  createProjectRootPath,
  joinProjectRelativePath,
} from "../../../shared/languageId.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

function initPythonLanguageId(): LanguageId {
  const parsed = createLanguageId("python");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

export const PYTHON_LANGUAGE_ID: LanguageId = initPythonLanguageId();

export const PYTHON_CONFIG_FILENAMES = [
  "pyproject.toml",
  "setup.cfg",
  "setup.py",
  "requirements.txt",
] as const;

export type PythonConfigFilename = (typeof PYTHON_CONFIG_FILENAMES)[number];
export type PythonLayoutKind = "src" | "flat";

export interface ParsedPyprojectSummary {
  readonly projectName: string | null;
  readonly hasProjectSection: boolean;
  readonly hasPoetrySection: boolean;
  readonly hasPytestSection: boolean;
  readonly pytestTestPaths: readonly string[];
  readonly declaredSourceRoots: readonly string[];
}

export interface PythonProjectConfig {
  readonly rootPath: ProjectRootPath;
  readonly manifestPath: WorkspacePath | null;
  readonly configFiles: readonly WorkspacePath[];
  readonly layout: PythonLayoutKind;
  readonly sourceRoots: readonly ProjectRootPath[];
  readonly pyproject: ParsedPyprojectSummary | null;
}

export interface PythonConfigError {
  readonly code: "INVALID_PYPROJECT_TOML" | "SYMLINK_ESCAPE" | "CONFIG_IO_ERROR";
  readonly causeCode?: string;
  readonly message: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function sanitizeRelativeRoot(raw: string): string | null {
  const normalized = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (normalized === "" || normalized === ".") return ".";
  if (normalized.startsWith("/") || normalized.split("/").includes("..")) return null;
  return normalized;
}

function addCleanRoot(roots: Set<string>, raw: unknown): void {
  if (typeof raw !== "string") return;
  const clean = sanitizeRelativeRoot(raw);
  if (clean !== null) roots.add(clean);
}

function extractDeclaredSourceRoots(toolTable: Record<string, unknown> | null): readonly string[] {
  const roots = new Set<string>();
  const setuptools = asRecord(toolTable?.setuptools);
  const pkgFind = asRecord(asRecord(setuptools?.packages)?.find);
  for (const entry of asStringArray(pkgFind?.where)) {
    addCleanRoot(roots, entry);
  }
  addCleanRoot(roots, asRecord(setuptools?.["package-dir"])?.[""]);

  const poetry = asRecord(toolTable?.poetry);
  if (Array.isArray(poetry?.packages)) {
    for (const item of poetry.packages) {
      addCleanRoot(roots, asRecord(item)?.from);
    }
  }
  return [...roots].sort();
}

export function parsePyprojectToml(
  content: string,
): Result<ParsedPyprojectSummary, PythonConfigError> {
  let raw: unknown;
  try {
    raw = parseToml(content);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return err({ code: "INVALID_PYPROJECT_TOML", message: `Invalid pyproject.toml: ${detail}` });
  }

  const root = asRecord(raw);
  const projectTable = asRecord(root?.project);
  const toolTable = asRecord(root?.tool);
  const poetryTable = asRecord(toolTable?.poetry);
  const pytestTable = asRecord(toolTable?.pytest);
  const pytestIni = asRecord(pytestTable?.ini_options);
  const projectName =
    typeof projectTable?.name === "string"
      ? projectTable.name
      : typeof poetryTable?.name === "string"
        ? poetryTable.name
        : null;

  return ok({
    projectName,
    hasProjectSection: projectTable !== null,
    hasPoetrySection: poetryTable !== null,
    hasPytestSection: pytestTable !== null,
    pytestTestPaths: asStringArray(pytestIni?.testpaths),
    declaredSourceRoots: extractDeclaredSourceRoots(toolTable),
  });
}

function isReadableFile(absPath: string): boolean {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return false;
    fs.accessSync(absPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function hasReadableDirectory(boundary: WorkspaceBoundary, relPath: WorkspacePath): boolean {
  const resolved = boundary.resolveInside(relPath);
  if (!resolved.ok) return false;
  try {
    return fs.statSync(resolved.value.absolutePath).isDirectory();
  } catch {
    return false;
  }
}

function resolveCandidateSourceRoots(
  boundary: WorkspaceBoundary,
  rootPath: ProjectRootPath,
  pyproject: ParsedPyprojectSummary | null,
): { readonly layout: PythonLayoutKind; readonly sourceRoots: readonly ProjectRootPath[] } {
  const roots: ProjectRootPath[] = [];
  const addRoot = (candidate: ProjectRootPath): void => {
    if (!roots.includes(candidate)) roots.push(candidate);
  };

  for (const rel of pyproject?.declaredSourceRoots ?? []) {
    if (rel === ".") {
      addRoot(rootPath);
      continue;
    }
    const joined = joinProjectRelativePath(rootPath, rel);
    if (joined.ok && hasReadableDirectory(boundary, joined.value)) {
      addRoot(joined.value);
    }
  }

  const srcJoined = joinProjectRelativePath(rootPath, "src");
  const hasSrcDir = srcJoined.ok && hasReadableDirectory(boundary, srcJoined.value);
  if (hasSrcDir) {
    addRoot(srcJoined.value);
  }
  if (roots.length === 0) {
    addRoot(rootPath);
  }

  const isSrcLayout =
    hasSrcDir ||
    roots.some((item) => item === "src" || item.endsWith("/src")) ||
    (pyproject?.declaredSourceRoots.includes("src") ?? false);
  return { layout: isSrcLayout ? "src" : "flat", sourceRoots: roots };
}

export function inspectPythonProjectConfig(
  boundary: WorkspaceBoundary,
  rootPath: ProjectRootPath,
): Result<PythonProjectConfig, PythonConfigError> {
  const foundConfigs: WorkspacePath[] = [];
  let pyprojectAbs: string | null = null;

  for (const fileName of PYTHON_CONFIG_FILENAMES) {
    const joined = joinProjectRelativePath(rootPath, fileName);
    if (!joined.ok) continue;
    const resolved = boundary.resolveInside(joined.value);
    if (!resolved.ok) {
      if (resolved.error.code === "SYMLINK_ESCAPE") {
        return err({
          code: "SYMLINK_ESCAPE",
          causeCode: "SYMLINK_ESCAPE",
          message: resolved.error.message,
        });
      }
      continue;
    }
    if (isReadableFile(resolved.value.absolutePath)) {
      foundConfigs.push(resolved.value.workspacePath);
      if (fileName === "pyproject.toml") {
        pyprojectAbs = resolved.value.absolutePath;
      }
    }
  }

  let pyproject: ParsedPyprojectSummary | null = null;
  if (pyprojectAbs !== null) {
    let rawContent: string;
    try {
      rawContent = fs.readFileSync(pyprojectAbs, "utf8");
    } catch {
      return err({ code: "CONFIG_IO_ERROR", message: "Failed to read pyproject.toml." });
    }
    const parsed = parsePyprojectToml(rawContent);
    if (!parsed.ok) return parsed;
    pyproject = parsed.value;
  }

  const { layout, sourceRoots } = resolveCandidateSourceRoots(boundary, rootPath, pyproject);
  const manifestPath = foundConfigs[0] ?? null;
  const sortedConfigFiles = [...foundConfigs].sort((left, right) => {
    const leftIdx = PYTHON_CONFIG_FILENAMES.indexOf(path.posix.basename(left) as PythonConfigFilename);
    const rightIdx = PYTHON_CONFIG_FILENAMES.indexOf(path.posix.basename(right) as PythonConfigFilename);
    return leftIdx !== rightIdx ? leftIdx - rightIdx : compareWorkspacePaths(left, right);
  });

  return ok({
    rootPath,
    manifestPath,
    configFiles: sortedConfigFiles,
    layout,
    sourceRoots,
    pyproject,
  });
}

export function derivePythonRootPathFromConfig(configPath: WorkspacePath): ProjectRootPath {
  const dir = path.posix.dirname(configPath);
  if (dir === "." || dir === "") return ".";
  const parsed = createProjectRootPath(dir);
  return parsed.ok ? parsed.value : ".";
}
