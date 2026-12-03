import { z } from "zod";
import { nonEmptyTrimmedString } from "./common.js";

export const sandboxMaintenanceWireSchema = z.strictObject({
  workspacePath: z.string(),
  action: z.enum(["status", "recover"]),
  apply: z.boolean().optional(),
  tsconfigPath: z.string().optional(),
});

export const sandboxMaintenanceArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  action: z.enum(["status", "recover"]),
  apply: z.boolean().optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
});

export const rollbackEvidenceWireSchema = z.strictObject({
  workspacePath: z.string(),
  evidenceId: z.string(),
  apply: z.boolean().optional(),
  tsconfigPath: z.string().optional(),
  authorName: z.string().optional(),
  authorEmail: z.string().optional(),
});

export const rollbackEvidenceArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  evidenceId: nonEmptyTrimmedString("evidenceId"),
  apply: z.boolean().optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  authorName: nonEmptyTrimmedString("authorName").optional(),
  authorEmail: nonEmptyTrimmedString("authorEmail").optional(),
});

export type SandboxMaintenanceArgs = z.infer<typeof sandboxMaintenanceArgsSchema>;
export type RollbackEvidenceArgs = z.infer<typeof rollbackEvidenceArgsSchema>;
