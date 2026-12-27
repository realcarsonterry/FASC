import { z } from "zod";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

const approvalWorkspacePathSchema = z
  .string()
  .trim()
  .min(1, "Approval scope.file must be a non-empty workspace-relative path.")
  .transform((raw, ctx): WorkspacePath => {
    const parsed = createWorkspacePath(raw);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.error.message });
      return z.NEVER;
    }
    return parsed.value;
  });

export const deleteApprovalScopeWireSchema = z.strictObject({
  operation: z.literal("delete"),
  projectId: z.string(),
  revision: z.string(),
  file: z.string(),
  riskReasons: z.array(z.string()),
});

export const deleteApprovalScopeStrictSchema = z.strictObject({
  operation: z.literal("delete"),
  projectId: z.string().trim().min(1, "Approval scope.projectId must be non-empty."),
  revision: z.string().trim().min(1, "Approval scope.revision must be non-empty."),
  file: approvalWorkspacePathSchema,
  riskReasons: z
    .array(z.string().trim().min(1, "Approval scope.riskReasons entries must be non-empty."))
    .min(1, "Approval scope.riskReasons must contain at least one risk reason."),
});

export const compositeApprovalScopeSchema = z.strictObject({
  operation: z.literal("compositeChangeset"),
  projectId: z.string().trim().min(1),
  revision: z.string().trim().min(1),
  planFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
