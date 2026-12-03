import { z } from "zod";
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
