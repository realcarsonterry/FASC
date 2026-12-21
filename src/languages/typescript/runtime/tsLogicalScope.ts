import type { SourceFile } from "ts-morph";
import { API_SCOPE_CALLABLE_HINT } from "../../contracts/public.js";
import type { LanguagePortError } from "../../contracts/public.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "./managedTsProject.js";

/**
 * Namespace prefix for file-derived module logical entries. Real `package.json` `exports`
 * keys always start with `.` (Node.js spec), so prefixing file-derived subpaths with
 * `module:` keeps the two namespaces strictly disjoint:
 *  - a disappearing package key (`"."` or `"./src"`) can never be masked by an index fallback
 *    (`"module:."` or `"module:./src"`);
 *  - `all-exports` can protect BOTH real package keys and source modules without collision.
 */
export const TS_MODULE_SCOPE_PREFIX = "module:";

/** The four index candidates that `auto` keeps resolving (plan slice 29.1). */
export const TS_INDEX_ENTRY_CANDIDATES = [
  "src/index.ts",
  "index.ts",
  "src/index.tsx",
  "index.tsx",
] as const;

const INDEX_FILE_PATTERN = /^index\.(ts|tsx|mts|cts)$/;
const TEST_DIRECTORY_PATTERN = /(^|\/)(tests?|__tests__)\//;
const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx|mts|cts)$/;

export interface TsResolvedEntryFile {
  readonly workspacePath: WorkspacePath;
  readonly sourceFile: SourceFile;
  /**
   * Importable logical scope:
   * - real `package.json` `exports` key verbatim (`"."`, `"./alias"`, ...) when declared;
   * - `"module:<subpath>"` when derived from a workspace source file (index fallback,
   *   `explicit-entries`, or `all-exports` source modules).
   */
  readonly logicalEntry: string;
}

export function isModuleLogicalEntry(logicalEntry: string): boolean {
  return logicalEntry.startsWith(TS_MODULE_SCOPE_PREFIX);
}

export function isPackageExportsLogicalEntry(logicalEntry: string): boolean {
  return !isModuleLogicalEntry(logicalEntry);
}

export function formatModuleLogicalEntry(subpath: string): string {
  return `${TS_MODULE_SCOPE_PREFIX}${subpath}`;
}

/**
 * File-derived public subpath fallback (plan slice 29.4). Used ONLY when no `package.json`
 * exports key declares the file (index candidates, explicit entries, all-exports source
 * modules): an index file resolves to its containing directory so a moved declaration inside
 * the same scope keeps one stable scope id. Never part of the locating information.
 */
export function resolveTsPublicSubpath(
  entryPath: WorkspacePath,
  projectRootPath: ProjectRootPath,
): string {
  const relative =
    projectRootPath === "."
      ? entryPath
      : entryPath.startsWith(`${projectRootPath}/`)
        ? entryPath.slice(projectRootPath.length + 1)
        : entryPath;
  const segments = relative.split("/");
  const fileName = segments[segments.length - 1] ?? "";
  if (!INDEX_FILE_PATTERN.test(fileName)) {
    return `./${relative}`;
  }
  const dir = segments.slice(0, -1).join("/");
  return dir.length === 0 ? "." : `./${dir}`;
}

/**
 * Dedups by LOGICAL entry, never by file: two exports keys pointing at the same file are
 * two distinct protected entries (plan slice 29.4), and real package keys (`"."`, `"./src"`)
 * live in a disjoint namespace from file-derived entries (`"module:."`, `"module:./src"`).
 */
export function mergeEntries(
  left: readonly TsResolvedEntryFile[],
  right: readonly TsResolvedEntryFile[],
): readonly TsResolvedEntryFile[] {
  const byLogical = new Map<string, TsResolvedEntryFile>();
  for (const entry of [...left, ...right]) {
    if (!byLogical.has(entry.logicalEntry)) {
      byLogical.set(entry.logicalEntry, entry);
    }
  }
  return [...byLogical.values()].sort((a, b) => {
    const logical = a.logicalEntry < b.logicalEntry ? -1 : a.logicalEntry > b.logicalEntry ? 1 : 0;
    return logical !== 0 ? logical : compareWorkspacePaths(a.workspacePath, b.workspacePath);
  });
}

export function toResolvedEntry(
  managedProject: ManagedTsProject,
  path: WorkspacePath,
  logicalEntry: string,
): TsResolvedEntryFile | null {
  const sourceFile = managedProject.getSourceFile(path);
  return sourceFile === null ? null : { workspacePath: path, sourceFile, logicalEntry };
}

function isInsideProject(entryPath: WorkspacePath, projectRootPath: ProjectRootPath): boolean {
  return projectRootPath === "." || entryPath.startsWith(`${projectRootPath}/`);
}

function tsconfigDirectoryPrefix(managedProject: ManagedTsProject): string {
  const lastSlash = managedProject.tsconfigPath.lastIndexOf("/");
  return lastSlash > 0 ? `${managedProject.tsconfigPath.slice(0, lastSlash)}/` : "";
}

export function resolveIndexModuleEntries(
  managedProject: ManagedTsProject,
  projectRootPath: ProjectRootPath,
): readonly TsResolvedEntryFile[] {
  const prefix = tsconfigDirectoryPrefix(managedProject);
  const found: TsResolvedEntryFile[] = [];
  for (const candidate of TS_INDEX_ENTRY_CANDIDATES) {
    const parsed = createWorkspacePath(`${prefix}${candidate}`);
    if (!parsed.ok) {
      continue;
    }
    const logicalEntry = formatModuleLogicalEntry(
      resolveTsPublicSubpath(parsed.value, projectRootPath),
    );
    const entry = toResolvedEntry(managedProject, parsed.value, logicalEntry);
    if (entry !== null) {
      found.push(entry);
      break;
    }
  }
  return found;
}

export function resolveAllModuleEntries(
  managedProject: ManagedTsProject,
  projectRootPath: ProjectRootPath,
): readonly TsResolvedEntryFile[] {
  return managedProject
    .getWorkspaceSourceFiles()
    .filter((file) => !TEST_DIRECTORY_PATTERN.test(file.workspacePath))
    .filter((file) => !TEST_FILE_PATTERN.test(file.workspacePath))
    .map((file) => ({
      workspacePath: file.workspacePath,
      sourceFile: file.sourceFile,
      logicalEntry: formatModuleLogicalEntry(
        resolveTsPublicSubpath(file.workspacePath, projectRootPath),
      ),
    }));
}

export function resolveExplicitModuleEntries(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
  readonly entries: readonly WorkspacePath[];
  readonly frozen: boolean;
}): Result<readonly TsResolvedEntryFile[], LanguagePortError> {
  if (params.entries.length === 0) {
    return err({
      code: "FILE_NOT_IN_PROJECT",
      languageId: params.languageId,
      causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
      message: "At least one explicit Public API entry file must be specified. " + API_SCOPE_CALLABLE_HINT,
    });
  }
  const uniquePaths = [...new Set(params.entries)].sort(compareWorkspacePaths);
  const resolved: TsResolvedEntryFile[] = [];
  for (const entryPath of uniquePaths) {
    if (!isInsideProject(entryPath, params.projectRootPath)) {
      return err({
        code: "INVALID_INPUT",
        languageId: params.languageId,
        causeCode: "PUBLIC_API_SCOPE_CONFLICT",
        message: `Public API entry file '${entryPath}' is outside project root '${params.projectRootPath}'. Cross-project entry files are rejected.`,
      });
    }
    const logicalEntry = formatModuleLogicalEntry(
      resolveTsPublicSubpath(entryPath, params.projectRootPath),
    );
    const entry = toResolvedEntry(params.managedProject, entryPath, logicalEntry);
    if (entry === null) {
      return err({
        code: "FILE_NOT_IN_PROJECT",
        languageId: params.languageId,
        causeCode: params.frozen ? "PUBLIC_API_SCOPE_ENTRY_REMOVED" : "PUBLIC_API_ENTRY_NOT_FOUND",
        message: params.frozen
          ? `Baseline Public API entry file '${entryPath}' no longer exists in the candidate. A candidate may not delete a baseline entry.`
          : `Public API entry file '${entryPath}' was not found in the TypeScript project. ` +
              API_SCOPE_CALLABLE_HINT,
      });
    }
    resolved.push(entry);
  }
  return ok(resolved);
}
