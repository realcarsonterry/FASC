import { z } from "zod";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

const workspacePathSchema = z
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

export const workspaceCommandArgsSchema = z.object({
  workspace: z.string().trim().min(1, "Workspace path must be a non-empty string."),
  tsconfig: z.string().trim().min(1, "tsconfig path must be non-empty when provided.").optional(),
  json: z.boolean().default(false),
});

export type WorkspaceCommandArgs = z.infer<typeof workspaceCommandArgsSchema>;

export const verifyCommandArgsSchema = workspaceCommandArgsSchema.extend({
  allowExec: z.boolean().default(false),
});

export type VerifyCommandArgs = z.infer<typeof verifyCommandArgsSchema>;

export const unknownApprovalRecordSchema = z.object({
  unknownId: z.string().trim().min(1, "Approval unknownId must be non-empty."),
  sourceFingerprint: z.string().trim().min(1, "Approval sourceFingerprint must be non-empty."),
  scope: z.object({
    operation: z.literal("moveSymbol"),
    symbolId: z.string().trim().min(1, "Approval scope.symbolId must be non-empty."),
    sourceFile: workspacePathSchema,
    targetFile: workspacePathSchema,
  }),
  approvedBy: z.string().trim().min(1, "Approval approvedBy must be non-empty."),
  reason: z.string().trim().min(1, "Approval reason must be non-empty."),
  approvedAt: z.string().trim().min(1).optional(),
});

export const refactorMoveCommandArgsSchema = workspaceCommandArgsSchema.extend({
  symbol: z.string().trim().min(1, "SymbolId (--symbol) must be a non-empty string."),
  to: z.string().trim().min(1, "Target file (--to) must be a non-empty string."),
  dryRun: z.boolean().default(false),
  preserveReExport: z.boolean().default(true),
  allowExec: z.boolean().default(false),
  expectedRevision: z.string().trim().min(1, "Expected revision must be non-empty.").optional(),
  commitMessage: z.string().trim().min(1, "Commit message must be non-empty.").optional(),
  approveUnknown: z.array(z.string()).default([]),
});

export type RefactorMoveCommandArgs = z.infer<typeof refactorMoveCommandArgsSchema>;
