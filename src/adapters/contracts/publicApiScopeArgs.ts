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

export function isPublicApiScopeMode(raw: string): raw is PublicApiScopeMode {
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

  if (rawEntries !== undefined && rawEntries.length === 0) {
    return {
      ok: false,
      message:
        "An explicit empty entryFiles array is rejected: supply at least one entry file or omit the parameter.",
    };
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
    if (mode !== "explicit-entries") {
      return {
        ok: false,
        message: `--entry-files conflicts with --public-api-mode '${mode}'; entry files are only allowed with mode 'explicit-entries'.`,
      };
    }
    return { ok: true, value: { scope: { mode: "explicit-entries", entries: parsed } } };
  }

  if (mode === undefined) {
    return { ok: true, value: {} };
  }
  if (mode === "explicit-entries") {
    return {
      ok: false,
      message: "--public-api-mode explicit-entries requires at least one --entry-files <path>.",
    };
  }
  return { ok: true, value: { scope: { mode } } };
}
