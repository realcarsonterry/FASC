import { z } from "zod";
import type { ApiScopeRequest } from "../../../languages/contracts/public.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export const UNKNOWN_SEVERITIES = ["blocking", "warning", "info"] as const;
export const REFACTOR_OPERATIONS = ["moveSymbol", "renameSymbol"] as const;

export const nonEmptyTrimmedString = (label: string) =>
  z.string().trim().min(1, `${label} must be a non-empty string.`);

export const workspacePathTransformSchema = z
  .string()
  .trim()
  .min(1, "Workspace-relative path must be a non-empty string.")
  .transform((raw, ctx): WorkspacePath => {
    const parsed = createWorkspacePath(raw);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.error.message });
      return z.NEVER;
    }
    return parsed.value;
  });

export const PUBLIC_API_SCOPE_MODE_VALUES = [
  "auto",
  "package-exports",
  "explicit-entries",
  "all-exports",
  "application",
] as const;

export interface PublicApiScopeFields {
  readonly publicApiMode?: (typeof PUBLIC_API_SCOPE_MODE_VALUES)[number] | undefined;
  readonly entryFiles?: readonly WorkspacePath[] | undefined;
}

/**
 * Rejects every conflicting or unusable Public API scope combination before the tool runs:
 * an explicit empty array, entry files combined with a non-explicit mode, and
 * `explicit-entries` without entries.
 */
export function validatePublicApiScopeFields(
  data: PublicApiScopeFields,
  ctx: z.RefinementCtx,
): void {
  const mode = data.publicApiMode;
  const entries = data.entryFiles;

  if (entries !== undefined && entries.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["entryFiles"],
      message:
        "An explicit empty entryFiles array is rejected: supply at least one entry file or omit the parameter.",
    });
    return;
  }
  if (entries !== undefined && mode !== undefined && mode !== "explicit-entries") {
    ctx.addIssue({
      code: "custom",
      path: ["entryFiles"],
      message: `entryFiles conflicts with publicApiMode '${mode}'; entry files are only allowed with publicApiMode 'explicit-entries'.`,
    });
    return;
  }
  if (mode === "explicit-entries" && entries === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["publicApiMode"],
      message: "publicApiMode 'explicit-entries' requires at least one entryFiles entry.",
    });
  }
}

/**
 * Maps validated MCP scope fields onto exactly one workflow parameter. Supplying both would
 * be a parameter conflict rejected by the language pack.
 */
export function buildPublicApiScopeInput(fields: PublicApiScopeFields): {
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
} {
  if (fields.publicApiMode !== undefined) {
    const scope: ApiScopeRequest =
      fields.publicApiMode === "explicit-entries"
        ? { mode: "explicit-entries", entries: fields.entryFiles ?? [] }
        : { mode: fields.publicApiMode };
    return { publicApiScope: scope };
  }
  if (fields.entryFiles !== undefined) {
    return { publicApiEntryFiles: fields.entryFiles };
  }
  return {};
}
