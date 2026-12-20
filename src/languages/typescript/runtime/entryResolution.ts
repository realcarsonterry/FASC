import type { SourceFile } from "ts-morph";
import type {
  ApiScopeMode,
  ApiScopeRequest,
  ApiScopeSelection,
  LanguagePortError,
} from "../../contracts/public.js";
import { API_SCOPE_CALLABLE_HINT } from "../../contracts/public.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "./managedTsProject.js";
import { resolvePackageExportEntries } from "./packageExportsResolver.js";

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
  /** Importable logical scope: the exports subpath key when declared, else the file-derived subpath. */
  readonly logicalEntry: string;
}

export interface TsEntryResolution {
  readonly mode: ApiScopeMode;
  readonly entries: readonly TsResolvedEntryFile[];
  readonly logicalEntries: readonly string[];
  readonly limitations: readonly string[];
  readonly buildConditionFingerprint: string;
}

/**
 * File-derived public subpath fallback (plan slice 29.4). Used ONLY when no `package.json`
 * exports key declares the file (index candidates, explicit entries, all-exports): an index
 * file resolves to its containing directory so a moved declaration inside the same scope
 * keeps one stable scope id. When exports declares the file, the importable specifier is the
 * exports KEY itself — resolved per key in `resolveDeclaredEntries`, never derived from the
 * file — and this function is not the identity source. Never part of the locating information.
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

function portError(
  languageId: LanguageId,
  code: "INVALID_INPUT" | "FILE_NOT_IN_PROJECT",
  causeCode: string,
  message: string,
): LanguagePortError {
  return { code, languageId, causeCode, message };
}

function isInsideProject(entryPath: WorkspacePath, projectRootPath: ProjectRootPath): boolean {
  return projectRootPath === "." || entryPath.startsWith(`${projectRootPath}/`);
}

function tsconfigDirectoryPrefix(managedProject: ManagedTsProject): string {
  const lastSlash = managedProject.tsconfigPath.lastIndexOf("/");
  return lastSlash > 0 ? `${managedProject.tsconfigPath.slice(0, lastSlash)}/` : "";
}

function toEntry(
  managedProject: ManagedTsProject,
  path: WorkspacePath,
  logicalEntry: string,
): TsResolvedEntryFile | null {
  const sourceFile = managedProject.getSourceFile(path);
  return sourceFile === null ? null : { workspacePath: path, sourceFile, logicalEntry };
}

function resolveIndexCandidates(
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
    const logicalEntry = resolveTsPublicSubpath(parsed.value, projectRootPath);
    const entry = toEntry(managedProject, parsed.value, logicalEntry);
    if (entry !== null) {
      found.push(entry);
      break;
    }
  }
  return found;
}

function resolveAllModuleEntries(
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
      logicalEntry: resolveTsPublicSubpath(file.workspacePath, projectRootPath),
    }));
}

function resolveExplicitEntries(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
  readonly entries: readonly WorkspacePath[];
  readonly frozen: boolean;
}): Result<readonly TsResolvedEntryFile[], LanguagePortError> {
  if (params.entries.length === 0) {
    return err(
      portError(
        params.languageId,
        "FILE_NOT_IN_PROJECT",
        "PUBLIC_API_ENTRY_NOT_FOUND",
        "At least one explicit Public API entry file must be specified. " + API_SCOPE_CALLABLE_HINT,
      ),
    );
  }
  const uniquePaths = [...new Set(params.entries)].sort(compareWorkspacePaths);
  const resolved: TsResolvedEntryFile[] = [];
  for (const entryPath of uniquePaths) {
    if (!isInsideProject(entryPath, params.projectRootPath)) {
      return err(
        portError(
          params.languageId,
          "INVALID_INPUT",
          "PUBLIC_API_SCOPE_CONFLICT",
          `Public API entry file '${entryPath}' is outside project root '${params.projectRootPath}'. Cross-project entry files are rejected.`,
        ),
      );
    }
    const logicalEntry = resolveTsPublicSubpath(entryPath, params.projectRootPath);
    const entry = toEntry(params.managedProject, entryPath, logicalEntry);
    if (entry === null) {
      return err(
        portError(
          params.languageId,
          "FILE_NOT_IN_PROJECT",
          params.frozen ? "PUBLIC_API_SCOPE_ENTRY_REMOVED" : "PUBLIC_API_ENTRY_NOT_FOUND",
          params.frozen
            ? `Baseline Public API entry file '${entryPath}' no longer exists in the candidate. A candidate may not delete a baseline entry.`
            : `Public API entry file '${entryPath}' was not found in the TypeScript project. ` +
                API_SCOPE_CALLABLE_HINT,
        ),
      );
    }
    resolved.push(entry);
  }
  return ok(resolved);
}

/**
 * Dedups by LOGICAL entry, never by file: two exports keys pointing at the same file are
 * two distinct protected entries (plan slice 29.4). Package keys win over the file-derived
 * index fallback because the key is the importable specifier when exports is declared.
 */
function mergeEntries(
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

function resolveDeclaredEntries(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
  readonly mode: "auto" | "package-exports";
  readonly frozen: boolean;
}): Result<TsEntryResolution, LanguagePortError> {
  const packageExports = resolvePackageExportEntries({
    boundary: params.managedProject.boundary,
    projectRootPath: params.projectRootPath,
    existsInProject: (candidate) => params.managedProject.getSourceFile(candidate) !== null,
  });
  const packageEntries: TsResolvedEntryFile[] = [];
  for (const subpathEntry of packageExports.subpathEntries) {
    const entry = toEntry(params.managedProject, subpathEntry.file, subpathEntry.subpath);
    if (entry !== null) {
      packageEntries.push(entry);
    }
  }

  if (packageExports.limitations.length > 0) {
    return err(
      portError(
        params.languageId,
        "INVALID_INPUT",
        "PUBLIC_API_SCOPE_INDETERMINATE",
        `The Public API protection scope cannot be determined statically: ${packageExports.limitations.join(" ")} ` +
          API_SCOPE_CALLABLE_HINT,
      ),
    );
  }

  // When exports declares a file, its key is the importable specifier; the file-derived
  // index fallback only adds files no exports key covers (exports encapsulation).
  const packageFiles = new Set(packageEntries.map((entry) => entry.workspacePath));
  const indexEntries = params.mode === "auto"
    ? resolveIndexCandidates(params.managedProject, params.projectRootPath)
        .filter((entry) => !packageFiles.has(entry.workspacePath))
    : [];
  const entries = mergeEntries(packageEntries, indexEntries);
  if (entries.length === 0) {
    return err(
      portError(
        params.languageId,
        "FILE_NOT_IN_PROJECT",
        params.frozen ? "PUBLIC_API_SCOPE_ENTRY_REMOVED" : "PUBLIC_API_ENTRY_NOT_FOUND",
        params.mode === "package-exports"
          ? "package.json declares no statically resolvable TypeScript entry. " + API_SCOPE_CALLABLE_HINT
          : `Could not auto-discover a Public API entry file (checked ${TS_INDEX_ENTRY_CANDIDATES.join(", ")}). ` +
              API_SCOPE_CALLABLE_HINT,
      ),
    );
  }
  return ok({
    mode: params.mode,
    entries,
    logicalEntries: entries.map((entry) => entry.logicalEntry),
    limitations: [],
    buildConditionFingerprint: packageExports.buildConditionFingerprint,
  });
}

function resolveByRequest(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
  readonly request: ApiScopeRequest;
  readonly frozen: boolean;
}): Result<TsEntryResolution, LanguagePortError> {
  const { request } = params;
  if (request.mode === "application") {
    return err(
      portError(
        params.languageId,
        "INVALID_INPUT",
        "PUBLIC_API_APPLICATION_MODE",
        "The project is declared as an application: no Public API protection scope exists, so the Public API gate is not executed.",
      ),
    );
  }
  if (request.mode === "explicit-entries") {
    const entries = resolveExplicitEntries({
      managedProject: params.managedProject,
      languageId: params.languageId,
      projectRootPath: params.projectRootPath,
      entries: request.entries,
      frozen: params.frozen,
    });
    if (!entries.ok) {
      return entries;
    }
    return ok({
      mode: "explicit-entries",
      entries: entries.value,
      logicalEntries: entries.value.map((entry) => entry.logicalEntry),
      limitations: [],
      buildConditionFingerprint: "explicit-entries",
    });
  }
  if (request.mode === "all-exports") {
    const entries = resolveAllModuleEntries(params.managedProject, params.projectRootPath);
    if (entries.length === 0) {
      return err(
        portError(
          params.languageId,
          "FILE_NOT_IN_PROJECT",
          "PUBLIC_API_ENTRY_NOT_FOUND",
          "The TypeScript project contains no non-test source module to protect.",
        ),
      );
    }
    return ok({
      mode: "all-exports",
      entries,
      logicalEntries: entries.map((entry) => entry.logicalEntry),
      limitations: [],
      buildConditionFingerprint: "all-exports",
    });
  }
  return resolveDeclaredEntries({
    managedProject: params.managedProject,
    languageId: params.languageId,
    projectRootPath: params.projectRootPath,
    mode: request.mode,
    frozen: params.frozen,
  });
}

/**
 * The single owner of Public API entry resolution. Shared by the snapshot collector and the
 * rename precheck so both always protect exactly the same scope.
 */
export function resolveTsPublicApiEntries(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
  readonly selection: ApiScopeSelection;
}): Result<TsEntryResolution, LanguagePortError> {
  if (params.selection.kind === "request") {
    return resolveByRequest({
      managedProject: params.managedProject,
      languageId: params.languageId,
      projectRootPath: params.projectRootPath,
      request: params.selection.request,
      frozen: false,
    });
  }

  const frozen = params.selection.scope;
  const request: ApiScopeRequest =
    frozen.mode === "explicit-entries"
      ? { mode: "explicit-entries", entries: frozen.entryFiles }
      : { mode: frozen.mode };
  const resolved = resolveByRequest({
    managedProject: params.managedProject,
    languageId: params.languageId,
    projectRootPath: params.projectRootPath,
    request,
    frozen: true,
  });

  // `all-exports` derives its entry set from the file system: a deleted module must surface as
  // removed exports in the diff, never as a scope error. Declared scopes must keep every
  // baseline logical entry so a candidate cannot delete an entry to approve itself.
  if (frozen.mode !== "all-exports") {
    const present = new Set(
      resolved.ok ? resolved.value.logicalEntries : ([] as readonly string[]),
    );
    const missing = frozen.logicalEntries.filter((entry) => !present.has(entry));
    if (missing.length > 0) {
      return err(
        portError(
          params.languageId,
          "FILE_NOT_IN_PROJECT",
          "PUBLIC_API_SCOPE_ENTRY_REMOVED",
          `The candidate removed baseline Public API scope entr${missing.length === 1 ? "y" : "ies"}: ${missing.join(", ")}. ` +
            "A candidate may not delete a baseline entry or shrink its exports to approve itself.",
        ),
      );
    }
  }
  if (!resolved.ok) {
    return resolved;
  }
  return ok(resolved.value);
}
