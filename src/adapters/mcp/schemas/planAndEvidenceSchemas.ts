import { z } from "zod";
import { nonEmptyTrimmedString, workspacePathTransformSchema } from "./common.js";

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
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  sarifPaths: z.array(z.string()).optional(),
});

export const generateRefactorPlanArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  sarifPaths: z.array(nonEmptyTrimmedString("sarifPaths[]")).max(20).optional(),
});

export const getRefactorSliceWireSchema = z.strictObject({
  workspacePath: z.string(),
  file: z.string(),
  symbolId: z.string().optional(),
  maxConsumers: z.number().int().optional(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
});

export const getRefactorSliceArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  file: workspacePathTransformSchema,
  symbolId: nonEmptyTrimmedString("symbolId").optional(),
  maxConsumers: z.number().int().min(1).max(200).optional(),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
});

export type GetEvidenceArgs = z.infer<typeof getEvidenceArgsSchema>;
export type GenerateRefactorPlanArgs = z.infer<typeof generateRefactorPlanArgsSchema>;
export type GetRefactorSliceArgs = z.infer<typeof getRefactorSliceArgsSchema>;
