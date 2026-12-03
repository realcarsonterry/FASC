import { z } from "zod";
import { nonEmptyTrimmedString } from "./common.js";

export const getEvidenceWireSchema = z.strictObject({
  evidenceId: z.string().optional(),
  offset: z.number().int().optional(),
  limit: z.number().int().optional(),
});

export const getEvidenceArgsSchema = z.strictObject({
  evidenceId: nonEmptyTrimmedString("evidenceId").optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const generateRefactorPlanWireSchema = z.strictObject({
  workspacePath: z.string(),
  tsconfigPath: z.string().optional(),
});

export const generateRefactorPlanArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
});

export type GetEvidenceArgs = z.infer<typeof getEvidenceArgsSchema>;
export type GenerateRefactorPlanArgs = z.infer<typeof generateRefactorPlanArgsSchema>;
