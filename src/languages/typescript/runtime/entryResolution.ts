import type {
  ApiScopeMode,
  ApiScopeRequest,
  ApiScopeSelection,
  LanguagePortError,
} from "../../contracts/public.js";
import {
  API_SCOPE_CALLABLE_HINT,
  API_SCOPE_EXPLICIT_ENTRIES_HINT,
} from "../../contracts/public.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { ManagedTsProject } from "./managedTsProject.js";
import { resolvePackageExportEntries } from "./packageExportsResolver.js";
import {
  TS_INDEX_ENTRY_CANDIDATES,
  isPackageExportsLogicalEntry,
  mergeEntries,
  resolveAllModuleEntries,
  resolveExplicitModuleEntries,
  resolveIndexModuleEntries,
  resolveTsPublicSubpath,
  toResolvedEntry,
} from "./tsLogicalScope.js";
import type { TsResolvedEntryFile } from "./tsLogicalScope.js";

export { TS_INDEX_ENTRY_CANDIDATES, resolveTsPublicSubpath };
export type { TsResolvedEntryFile };

export interface TsEntryResolution {
  readonly mode: ApiScopeMode;
  readonly entries: readonly TsResolvedEntryFile[];
  readonly logicalEntries: readonly string[];
  readonly limitations: readonly string[];
  readonly buildConditionFingerprint: string;
}

function portError(
  languageId: LanguageId,
  code: "INVALID_INPUT" | "FILE_NOT_IN_PROJECT",
  causeCode: string,
  message: string,
): LanguagePortError {
  return { code, languageId, causeCode, message };
}

interface ResolvedPackageEntries {
  readonly declared: boolean;
  readonly entries: readonly TsResolvedEntryFile[];
  readonly buildConditionFingerprint: string;
}

function resolvePackageKeysOrFail(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
}): Result<ResolvedPackageEntries, LanguagePortError> {
  const packageExports = resolvePackageExportEntries({
    boundary: params.managedProject.boundary,
    projectRootPath: params.projectRootPath,
    existsInProject: (candidate) => params.managedProject.getSourceFile(candidate) !== null,
  });
  if (packageExports.limitations.length > 0) {
    return err(
      portError(
        params.languageId,
        "INVALID_INPUT",
        "PUBLIC_API_SCOPE_INDETERMINATE",
        `The Public API protection scope cannot be determined statically: ${packageExports.limitations.join(" ")} ` +
          API_SCOPE_EXPLICIT_ENTRIES_HINT,
      ),
    );
  }
  const entries: TsResolvedEntryFile[] = [];
  for (const subpathEntry of packageExports.subpathEntries) {
    const entry = toResolvedEntry(params.managedProject, subpathEntry.file, subpathEntry.subpath);
    if (entry !== null) {
      entries.push(entry);
    }
  }
  return ok({
    declared: packageExports.declared,
    entries,
    buildConditionFingerprint: packageExports.buildConditionFingerprint,
  });
}

function resolveDeclaredEntries(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
  readonly mode: "auto" | "package-exports";
  readonly frozen: boolean;
}): Result<TsEntryResolution, LanguagePortError> {
  const pkgResult = resolvePackageKeysOrFail(params);
  if (!pkgResult.ok) {
    return pkgResult;
  }
  const packageEntries = pkgResult.value.entries;
  const packageFiles = new Set(packageEntries.map((entry) => entry.workspacePath));
  const indexEntries = params.mode === "auto"
    ? resolveIndexModuleEntries(params.managedProject, params.projectRootPath)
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
    buildConditionFingerprint: pkgResult.value.buildConditionFingerprint,
  });
}

function resolveAllExportsEntries(params: {
  readonly managedProject: ManagedTsProject;
  readonly languageId: LanguageId;
  readonly projectRootPath: ProjectRootPath;
  readonly frozen: boolean;
}): Result<TsEntryResolution, LanguagePortError> {
  const pkgResult = resolvePackageKeysOrFail(params);
  if (!pkgResult.ok) {
    return pkgResult;
  }
  const moduleEntries = resolveAllModuleEntries(params.managedProject, params.projectRootPath);
  const entries = mergeEntries(pkgResult.value.entries, moduleEntries);
  if (entries.length === 0) {
    return err(
      portError(
        params.languageId,
        "FILE_NOT_IN_PROJECT",
        params.frozen ? "PUBLIC_API_SCOPE_ENTRY_REMOVED" : "PUBLIC_API_ENTRY_NOT_FOUND",
        "The TypeScript project contains no non-test source module to protect.",
      ),
    );
  }
  return ok({
    mode: "all-exports",
    entries,
    logicalEntries: entries.map((entry) => entry.logicalEntry),
    limitations: [],
    buildConditionFingerprint: pkgResult.value.declared
      ? `all-exports:${pkgResult.value.buildConditionFingerprint}`
      : "all-exports",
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
    const entries = resolveExplicitModuleEntries({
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
    return resolveAllExportsEntries(params);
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

  if (!resolved.ok && resolved.error.causeCode === "PUBLIC_API_SCOPE_INDETERMINATE") {
    return resolved;
  }

  // `all-exports` derives module entries from the file system (deleted modules surface as
  // removed exports in the diff), while every baseline declared package exports key MUST still
  // remain present. Declared/explicit scopes require every baseline logical entry to survive.
  const requiredBaseline =
    frozen.mode === "all-exports"
      ? frozen.logicalEntries.filter(isPackageExportsLogicalEntry)
      : frozen.logicalEntries;
  const present = new Set(
    resolved.ok ? resolved.value.logicalEntries : ([] as readonly string[]),
  );
  const missing = requiredBaseline.filter((entry) => !present.has(entry));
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
  return resolved;
}
