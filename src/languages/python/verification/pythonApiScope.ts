import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ApiScopeSelection, LanguagePortError } from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import { buildPythonModuleIndex } from "../runtime/pythonModuleResolver.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import { resolvePythonEntryScopeId } from "./pythonPublicApiIdentity.js";

const PYTHON_SUPPORTED_SCOPE_HINT =
  'Supported modes for Python: omit the mode (pack default) or use "explicit-entries" ' +
  "(CLI: --public-api-mode explicit-entries --entry-files <path>; " +
  'MCP: publicApiMode: "explicit-entries", entryFiles: ["<path>"]).';

function scopeError(causeCode: string, message: string): LanguagePortError {
  return { code: "INVALID_INPUT", languageId: PYTHON_LANGUAGE_ID, causeCode, message };
}

/** Python supports the pack default plus explicit entries; every other mode fails closed. */
export function rejectUnsupportedPythonScope(
  selection: ApiScopeSelection,
): LanguagePortError | null {
  const mode = selection.kind === "frozen" ? selection.scope.mode : selection.request.mode;
  if (mode === "auto" || mode === "explicit-entries") {
    return null;
  }
  if (mode === "application") {
    return scopeError(
      "PUBLIC_API_APPLICATION_MODE",
      "The project is declared as an application: no Public API protection scope exists, so the Public API gate is not executed.",
    );
  }
  return scopeError(
    "PUBLIC_API_SCOPE_UNSUPPORTED",
    `Public API protection mode '${mode}' is not supported for Python projects. ${PYTHON_SUPPORTED_SCOPE_HINT}`,
  );
}

function resolveExplicitEntries(
  context: PythonProjectContext,
  entries: readonly WorkspacePath[],
  frozen: boolean,
): Result<readonly ParsedPythonFile[], LanguagePortError> {
  if (entries.length === 0) {
    return err({
      code: "FILE_NOT_IN_PROJECT",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
      message: "At least one explicit Public API entry file must be specified.",
    });
  }
  const resolved: ParsedPythonFile[] = [];
  for (const entryPath of [...new Set(entries)].sort(compareWorkspacePaths)) {
    const parsed = context.filesByPath.get(entryPath);
    if (parsed === undefined) {
      return err({
        code: "FILE_NOT_IN_PROJECT",
        languageId: PYTHON_LANGUAGE_ID,
        causeCode: frozen ? "PUBLIC_API_SCOPE_ENTRY_REMOVED" : "PUBLIC_API_ENTRY_NOT_FOUND",
        message: frozen
          ? `Baseline Public API entry file '${entryPath}' no longer exists in the candidate. A candidate may not delete a baseline entry.`
          : `Public API entry file '${entryPath}' was not found in the Python project.`,
      });
    }
    resolved.push(parsed);
  }
  return ok(resolved);
}

function resolveDefaultEntries(
  context: PythonProjectContext,
): Result<readonly ParsedPythonFile[], LanguagePortError> {
  const nonTestFiles = context.files.filter((file) => !file.isTestFile);
  const topLevelInits = nonTestFiles.filter((file) => {
    if (file.workspacePath.split("/").pop() !== "__init__.py") {
      return false;
    }
    return context.config.sourceRoots.some((root) => {
      const rel =
        root === "."
          ? file.workspacePath
          : file.workspacePath.startsWith(`${root}/`)
            ? file.workspacePath.slice(root.length + 1)
            : null;
      return rel !== null && rel.split("/").length <= 2;
    });
  });

  const chosen = topLevelInits.length > 0 ? topLevelInits : nonTestFiles;
  if (chosen.length === 0) {
    return err({
      code: "FILE_NOT_IN_PROJECT",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "PUBLIC_API_ENTRY_NOT_FOUND",
      message: "No non-test Python source modules found for Public API snapshot.",
    });
  }
  return ok([...chosen].sort((a, b) => compareWorkspacePaths(a.workspacePath, b.workspacePath)));
}

export function resolvePythonEntryFiles(
  context: PythonProjectContext,
  selection: ApiScopeSelection,
): Result<readonly ParsedPythonFile[], LanguagePortError> {
  if (selection.kind === "frozen") {
    if (selection.scope.mode === "explicit-entries") {
      return resolveExplicitEntries(context, selection.scope.entryFiles, true);
    }
    return resolveFrozenDefaultEntries(context, selection.scope.logicalEntries);
  }
  if (selection.request.mode === "explicit-entries") {
    return resolveExplicitEntries(context, selection.request.entries, false);
  }
  return resolveDefaultEntries(context);
}

/**
 * The frozen LOGICAL scope is the set of importable module ids, never the baseline file list:
 * the candidate re-resolves the pack default so a new module inside an already protected
 * scope stays comparable, while deleting a baseline module surfaces as a scope removal.
 */
function resolveFrozenDefaultEntries(
  context: PythonProjectContext,
  logicalEntries: readonly string[],
): Result<readonly ParsedPythonFile[], LanguagePortError> {
  const defaults = resolveDefaultEntries(context);
  if (!defaults.ok) {
    return defaults;
  }
  const moduleIndex = buildPythonModuleIndex(context);
  const present = new Set(
    defaults.value.map((entry) => resolvePythonEntryScopeId(entry, moduleIndex)),
  );
  const missing = logicalEntries.filter((entry) => !present.has(entry));
  if (missing.length > 0) {
    return err({
      code: "FILE_NOT_IN_PROJECT",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "PUBLIC_API_SCOPE_ENTRY_REMOVED",
      message:
        `The candidate removed baseline Public API scope entr${missing.length === 1 ? "y" : "ies"}: ${missing.join(", ")}. ` +
        "A candidate may not delete a baseline entry or shrink its exports to approve itself.",
    });
  }
  return defaults;
}
