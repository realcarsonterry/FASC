import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ApiScopeRequest } from "../../languages/contracts/public.js";

export const PUBLIC_API_SCOPE_MODES = [
  "auto",
  "package-exports",
  "explicit-entries",
  "all-exports",
  "application",
] as const;

export type PublicApiScopeMode = (typeof PUBLIC_API_SCOPE_MODES)[number];

function isPublicApiScopeMode(raw: string): raw is PublicApiScopeMode {
  return (PUBLIC_API_SCOPE_MODES as readonly string[]).includes(raw);
}

/**
 * Normalised Public API protection-scope arguments shared by the CLI and MCP entry points.
 * `entryFiles` and `mode` are mutually exclusive unless the mode is `explicit-entries`.
 */
export interface PublicApiScopeArgs {
  readonly entryFiles?: readonly WorkspacePath[];
  readonly scope?: ApiScopeRequest;
}

export type PublicApiScopeParseResult =
  | { readonly ok: true; readonly value: PublicApiScopeArgs }
  | { readonly ok: false; readonly message: string };

export interface RawPublicApiScopeInput {
  readonly mode?: string | undefined;
  readonly entryFiles?: readonly string[] | undefined;
}

const MODE_LIST = PUBLIC_API_SCOPE_MODES.join("|");

export interface PublicApiScopeCombinationIssue {
  readonly field: "entryFiles" | "publicApiMode";
  readonly message: string;
}

export interface PublicApiScopeCombinationLabels {
  readonly modeLabel: string;
  readonly entryLabel: string;
  readonly conflictModeWord?: string;
  readonly requiredEntrySuffix?: string;
}

const DEFAULT_COMBINATION_LABELS: Required<PublicApiScopeCombinationLabels> = {
  modeLabel: "publicApiMode",
  entryLabel: "entryFiles",
  conflictModeWord: "publicApiMode",
  requiredEntrySuffix: "entry",
};

/**
 * Single source of truth for conflicting / unusable Public API scope combinations
 * shared by both the CLI parser and the MCP Zod refinements.
 */
export function validatePublicApiScopeCombination(
  mode: PublicApiScopeMode | undefined,
  entryCount: number | undefined,
  labels?: PublicApiScopeCombinationLabels,
): PublicApiScopeCombinationIssue | null {
  const { modeLabel, entryLabel, conflictModeWord, requiredEntrySuffix } = {
    ...DEFAULT_COMBINATION_LABELS,
    ...labels,
  };

  if (entryCount === 0) {
    return {
      field: "entryFiles",
      message:
        "An explicit empty entryFiles array is rejected: supply at least one entry file or omit the parameter.",
    };
  }
  if (entryCount !== undefined && mode !== undefined && mode !== "explicit-entries") {
    return {
      field: "entryFiles",
      message: `${entryLabel} conflicts with ${modeLabel} '${mode}'; entry files are only allowed with ${conflictModeWord} 'explicit-entries'.`,
    };
  }
  if (mode === "explicit-entries" && entryCount === undefined) {
    return {
      field: "publicApiMode",
      message: `${modeLabel} 'explicit-entries' requires at least one ${entryLabel} ${requiredEntrySuffix}.`,
    };
  }
  return null;
}

/**
 * Rejects every conflicting / unusable combination before anything reaches the workflow:
 * an explicit empty array, a mode that conflicts with entry files, an unknown mode, and
 * `explicit-entries` without entries.
 */
export function parsePublicApiScopeArgs(raw: RawPublicApiScopeInput): PublicApiScopeParseResult {
  const rawEntries = raw.entryFiles;
  const mode = raw.mode;

  if (mode !== undefined && !isPublicApiScopeMode(mode)) {
    return { ok: false, message: `--public-api-mode must be one of ${MODE_LIST}; got '${mode}'.` };
  }

  const combinationIssue = validatePublicApiScopeCombination(
    mode,
    rawEntries === undefined ? undefined : rawEntries.length,
    {
      modeLabel: "--public-api-mode",
      entryLabel: "--entry-files",
      conflictModeWord: "mode",
      requiredEntrySuffix: "<path>",
    },
  );
  if (combinationIssue !== null) {
    return { ok: false, message: combinationIssue.message };
  }

  if (rawEntries !== undefined) {
    const parsed: WorkspacePath[] = [];
    for (const entry of rawEntries) {
      const candidate = createWorkspacePath(entry);
      if (!candidate.ok) {
        return { ok: false, message: `Invalid entry file '${entry}': ${candidate.error.message}` };
      }
      parsed.push(candidate.value);
    }
    if (mode === undefined) {
      // Legacy `publicApiEntryFiles` shape, kept byte-compatible with prior releases.
      return { ok: true, value: { entryFiles: parsed } };
    }
    return { ok: true, value: { scope: { mode: "explicit-entries", entries: parsed } } };
  }

  if (mode === undefined || mode === "explicit-entries") {
    return { ok: true, value: {} };
  }
  return { ok: true, value: { scope: { mode } } };
}
