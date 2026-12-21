import type { LanguageId, ProjectUnitId } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { LanguagePortError } from "./portErrorTypes.js";

/**
 * Protection-scope modes for the Public API gate (plan slice 29.1 / 29.5).
 *
 * - `auto` — the four index candidates plus statically determinable package subpaths.
 *   Exports outside the resolved entries are reported as uncovered, never silently protected.
 * - `package-exports` — only `package.json` mappings that can be statically resolved to a
 *   source file inside the project; indeterminate conditional/wildcard/dist mappings become
 *   limitations and require explicit entries.
 * - `explicit-entries` — semantically identical to the legacy `publicApiEntryFiles`.
 * - `all-exports` — every non-test source module; strict mode responsible for deep-module deletion.
 * - `application` — the project declares no library contract; the API gate is not executed.
 */
export type ApiScopeMode =
  | "auto"
  | "package-exports"
  | "explicit-entries"
  | "all-exports"
  | "application";

/**
 * Client-facing scope request. `explicit-entries` is the only mode that carries paths; every
 * other mode is resolved by the language pack.
 */
export type ApiScopeRequest =
  | { readonly mode: Exclude<ApiScopeMode, "explicit-entries"> }
  | { readonly mode: "explicit-entries"; readonly entries: readonly WorkspacePath[] };

/**
 * Coverage disclosure. `discoveredCount` is only present when the language pack really
 * enumerated every module; an unknown total must never be turned into a percentage.
 */
export interface ApiCoverage {
  readonly protectedCount: number;
  readonly discoveredCount?: number;
  readonly limitations: readonly string[];
  /**
   * Named identities (`<workspacePath>::<exportName>`) of exports outside the resolved
   * protection scope. Present only when the language pack really enumerated them, so a
   * narrow scope discloses exactly what it does NOT protect instead of passing silently.
   */
  readonly uncoveredExports?: readonly string[];
}

/**
 * Baseline-generated frozen LOGICAL scope. Clients may never supply it: a candidate is always
 * re-captured inside the baseline scope so deleting an entry or shrinking `exports` can never
 * silently approve itself. `entryFiles` is locating information only — the logical scope is
 * `logicalEntries`, and new source files inside an already protected scope stay comparable.
 * For TypeScript with a declared `package.json` exports map, each resolvable public subpath
 * KEY is one logical entry (two keys pointing at the same file are two protected entries,
 * plan slice 29.4); without exports keys the file-derived public subpath is the fallback.
 */
export interface ResolvedApiScope {
  readonly projectId: ProjectUnitId;
  readonly mode: ApiScopeMode;
  readonly logicalEntries: readonly string[];
  readonly entryFiles: readonly WorkspacePath[];
  readonly buildConditionFingerprint: string;
}

/**
 * Structural view of `CaptureUnifiedPublicApiInput`. Declared here (instead of importing
 * `languagePorts`) so the contract package keeps zero import cycles.
 */
export interface ApiScopeSelectionInput {
  readonly entryFiles?: readonly WorkspacePath[];
  readonly scope?: ApiScopeRequest;
  readonly frozenScope?: ResolvedApiScope;
}

export type ApiScopeSelection =
  | { readonly kind: "request"; readonly request: ApiScopeRequest }
  | { readonly kind: "frozen"; readonly scope: ResolvedApiScope };

/**
 * Every parameter named in a scope error is a real, callable CLI / MCP surface parameter.
 * Regression coverage asserts that each one actually resolves.
 */
export const API_SCOPE_EXPLICIT_ENTRIES_HINT =
  "Pass explicit entry files (CLI: --public-api-mode explicit-entries --entry-files <path>; " +
  'MCP: publicApiMode: "explicit-entries", entryFiles: ["<path>"]).';

export const API_SCOPE_CALLABLE_HINT =
  "Pass explicit entry files (CLI: --public-api-mode explicit-entries --entry-files <path>; " +
  'MCP: publicApiMode: "explicit-entries", entryFiles: ["<path>"]) or protect every module ' +
  '(CLI: --public-api-mode all-exports; MCP: publicApiMode: "all-exports").';

function scopeError(
  languageId: LanguageId,
  code: "INVALID_INPUT" | "FILE_NOT_IN_PROJECT",
  causeCode: string,
  message: string,
): LanguagePortError {
  return { code, languageId, causeCode, message };
}

/**
 * Normalises a client input into exactly one selection. Rejects parameter conflicts
 * (`entryFiles` + `scope`, or a baseline `frozenScope` mixed with client parameters).
 */
export function normalizeApiScopeSelection(
  input: ApiScopeSelectionInput | undefined,
  languageId: LanguageId,
): Result<ApiScopeSelection, LanguagePortError> {
  const hasEntries = input?.entryFiles !== undefined;
  const hasScope = input?.scope !== undefined;
  if (input?.frozenScope !== undefined) {
    if (hasEntries || hasScope) {
      return err(
        scopeError(
          languageId,
          "INVALID_INPUT",
          "PUBLIC_API_SCOPE_CONFLICT",
          "A frozen baseline scope cannot be combined with client-supplied entryFiles or scope parameters.",
        ),
      );
    }
    return ok({ kind: "frozen", scope: input.frozenScope });
  }
  if (hasEntries && hasScope) {
    return err(
      scopeError(
        languageId,
        "INVALID_INPUT",
        "PUBLIC_API_SCOPE_CONFLICT",
        "entryFiles and scope are mutually exclusive; supply exactly one. " + API_SCOPE_CALLABLE_HINT,
      ),
    );
  }
  if (input?.entryFiles !== undefined) {
    return ok({ kind: "request", request: { mode: "explicit-entries", entries: input.entryFiles } });
  }
  if (input?.scope !== undefined) {
    return ok({ kind: "request", request: input.scope });
  }
  return ok({ kind: "request", request: { mode: "auto" } });
}
