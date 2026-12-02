import { z } from "zod";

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
