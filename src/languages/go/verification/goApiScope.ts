import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ApiScopeSelection, LanguagePortError } from "../../contracts/public.js";
import { makeGoError } from "../runtime/goModParser.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";

const GO_SUPPORTED_SCOPE_HINT =
  'Supported modes for Go: omit the mode (pack default) or use "explicit-entries" ' +
  "(CLI: --public-api-mode explicit-entries --entry-files <path>; " +
  'MCP: publicApiMode: "explicit-entries", entryFiles: ["<path>"]).';

/** Go supports the pack default plus explicit entries; every other mode fails closed. */
export function rejectUnsupportedGoScope(selection: ApiScopeSelection): LanguagePortError | null {
  const mode = selection.kind === "frozen" ? selection.scope.mode : selection.request.mode;
  if (mode === "auto" || mode === "explicit-entries") {
    return null;
  }
  if (mode === "application") {
    return makeGoError(
      "INVALID_INPUT",
      "The project is declared as an application: no Public API protection scope exists, so the Public API gate is not executed.",
      "PUBLIC_API_APPLICATION_MODE",
    );
  }
  return makeGoError(
    "INVALID_INPUT",
    `Public API protection mode '${mode}' is not supported for Go projects. ${GO_SUPPORTED_SCOPE_HINT}`,
    "PUBLIC_API_SCOPE_UNSUPPORTED",
  );
}

function resolveExplicitGoEntries(
  context: GoProjectContext,
  entries: readonly WorkspacePath[],
  frozen: boolean,
): Result<readonly ParsedGoFile[], LanguagePortError> {
  const targets: ParsedGoFile[] = [];
  for (const entry of entries) {
    const found = context.fileByPath.get(entry);
    if (found === undefined) {
      return err(
        makeGoError(
          "FILE_NOT_IN_PROJECT",
          frozen
            ? `Baseline Public API entry file '${entry}' no longer exists in the candidate. A candidate may not delete a baseline entry.`
            : `Public API entry file '${entry}' was not found in Go project '${context.projectUnit.projectId}'.`,
          frozen ? "PUBLIC_API_SCOPE_ENTRY_REMOVED" : "PUBLIC_API_ENTRY_NOT_FOUND",
        ),
      );
    }
    targets.push(found);
  }
  return ok(targets);
}

/**
 * The frozen LOGICAL scope is the set of package import paths, never the baseline file list:
 * the candidate re-resolves every non-test file so a new file inside an already protected
 * package stays comparable (same-package move), while deleting a whole baseline package
 * surfaces as a scope removal instead of silently shrinking the protected surface.
 */
function resolvePackDefaultTargets(
  context: GoProjectContext,
  selection: ApiScopeSelection,
): Result<readonly ParsedGoFile[], LanguagePortError> {
  const targets = context.files.filter((file) => !file.isTestFile);
  if (selection.kind === "frozen") {
    const present = new Set<string>();
    for (const file of targets) {
      const identity = context.packageIdentityByDir.get(file.packageDir);
      if (identity !== undefined) {
        present.add(identity);
      }
    }
    const missing = selection.scope.logicalEntries.filter((entry) => !present.has(entry));
    if (missing.length > 0) {
      return err(
        makeGoError(
          "FILE_NOT_IN_PROJECT",
          `The candidate removed baseline Public API package scope entr${missing.length === 1 ? "y" : "ies"}: ${missing.join(", ")}. ` +
            "A candidate may not delete a baseline entry or shrink its exports to approve itself.",
          "PUBLIC_API_SCOPE_ENTRY_REMOVED",
        ),
      );
    }
  }
  return ok(targets);
}

export function resolveGoTargetFiles(
  context: GoProjectContext,
  selection: ApiScopeSelection,
): Result<readonly ParsedGoFile[], LanguagePortError> {
  if (selection.kind === "frozen") {
    return selection.scope.mode === "explicit-entries" && selection.scope.entryFiles.length > 0
      ? resolveExplicitGoEntries(context, selection.scope.entryFiles, true)
      : resolvePackDefaultTargets(context, selection);
  }
  return selection.request.mode === "explicit-entries" && selection.request.entries.length > 0
    ? resolveExplicitGoEntries(context, selection.request.entries, false)
    : resolvePackDefaultTargets(context, selection);
}
