import { z } from "zod";
import { SYMBOL_KINDS } from "../../../shared/symbolId.js";
import { nonEmptyTrimmedString, workspacePathTransformSchema } from "./common.js";

export const listSymbolsWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  file: z.string().optional(),
  kind: z.enum(SYMBOL_KINDS).optional(),
  exportedOnly: z.boolean().optional(),
  offset: z.number().int().optional(),
  limit: z.number().int().optional(),
});

export const listSymbolsArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  file: workspacePathTransformSchema.optional(),
  kind: z.enum(SYMBOL_KINDS).optional(),
  exportedOnly: z.boolean().optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const findReferencesWireSchema = z.strictObject({
  workspacePath: z.string(),
  symbolId: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  includeDeclaration: z.boolean().optional(),
});

export const findReferencesArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  symbolId: nonEmptyTrimmedString("symbolId"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  includeDeclaration: z.boolean().optional(),
});

export type ListSymbolsArgs = z.infer<typeof listSymbolsArgsSchema>;
export type FindReferencesArgs = z.infer<typeof findReferencesArgsSchema>;
