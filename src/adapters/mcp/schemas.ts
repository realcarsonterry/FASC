import { z } from "zod";
import { SYMBOL_KINDS } from "../../shared/symbolId.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

const UNKNOWN_SEVERITIES = ["blocking", "warning", "info"] as const;
const REFACTOR_OPERATIONS = ["moveSymbol", "renameSymbol"] as const;

const nonEmptyTrimmedString = (label: string) =>
  z.string().trim().min(1, `${label} must be a non-empty string.`);

const workspacePathTransformSchema = z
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

const approvalScopeWireSchema = z.strictObject({
  operation: z.enum(REFACTOR_OPERATIONS),
  symbolId: z.string(),
  sourceFile: z.string(),
  targetFile: z.string().optional(),
  newName: z.string().optional(),
});

const approvalRecordWireSchema = z.strictObject({
  unknownId: z.string(),
  sourceFingerprint: z.string(),
  scope: approvalScopeWireSchema,
  approvedBy: z.string(),
  reason: z.string(),
  approvedAt: z.string().optional(),
});

export const openWorkspaceWireSchema = z.strictObject({
  workspacePath: z.string(),
  tsconfigPath: z.string().optional(),
});

export const openWorkspaceArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
});

export const dependencySummaryWireSchema = z.strictObject({
  workspacePath: z.string(),
  tsconfigPath: z.string().optional(),
  topHotspotsLimit: z.number().int().optional(),
  includeEdges: z.boolean().optional(),
});

export const dependencySummaryArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  topHotspotsLimit: z.number().int().min(1).max(100).optional(),
  includeEdges: z.boolean().optional(),
});

export const listSymbolsWireSchema = z.strictObject({
  workspacePath: z.string(),
  tsconfigPath: z.string().optional(),
  file: z.string().optional(),
  kind: z.enum(SYMBOL_KINDS).optional(),
  exportedOnly: z.boolean().optional(),
  offset: z.number().int().optional(),
  limit: z.number().int().optional(),
});

export const listSymbolsArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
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
  tsconfigPath: z.string().optional(),
  includeDeclaration: z.boolean().optional(),
});

export const findReferencesArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  symbolId: nonEmptyTrimmedString("symbolId"),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  includeDeclaration: z.boolean().optional(),
});

export const listUnknownsWireSchema = z.strictObject({
  workspacePath: z.string(),
  tsconfigPath: z.string().optional(),
  severity: z.enum(UNKNOWN_SEVERITIES).optional(),
  file: z.string().optional(),
  offset: z.number().int().optional(),
  limit: z.number().int().optional(),
});

export const listUnknownsArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  severity: z.enum(UNKNOWN_SEVERITIES).optional(),
  file: workspacePathTransformSchema.optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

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

const moveApprovalScopeSchema = z.strictObject({
  operation: z.literal("moveSymbol"),
  symbolId: nonEmptyTrimmedString("scope.symbolId"),
  sourceFile: workspacePathTransformSchema,
  targetFile: workspacePathTransformSchema,
});

const renameApprovalScopeSchema = z.strictObject({
  operation: z.literal("renameSymbol"),
  symbolId: nonEmptyTrimmedString("scope.symbolId"),
  sourceFile: workspacePathTransformSchema,
  newName: nonEmptyTrimmedString("scope.newName"),
});

const approvedUnknownStrictSchema = z.strictObject({
  unknownId: nonEmptyTrimmedString("unknownId"),
  sourceFingerprint: nonEmptyTrimmedString("sourceFingerprint"),
  scope: z.discriminatedUnion("operation", [
    moveApprovalScopeSchema,
    renameApprovalScopeSchema,
  ]),
  approvedBy: nonEmptyTrimmedString("approvedBy"),
  reason: nonEmptyTrimmedString("reason"),
  approvedAt: nonEmptyTrimmedString("approvedAt").optional(),
});

export const applySafeRefactorWireSchema = z.strictObject({
  workspacePath: z.string(),
  tsconfigPath: z.string().optional(),
  operation: z.enum(REFACTOR_OPERATIONS),
  symbolId: z.string(),
  targetFile: z.string().optional(),
  preserveReExport: z.boolean().optional(),
  newName: z.string().optional(),
  dryRun: z.boolean().optional(),
  expectedRevision: z.string().optional(),
  commitMessage: z.string().optional(),
  allowProjectTestExecution: z.boolean().optional(),
  testExecutionReason: z.string().optional(),
  approvedUnknowns: z.array(approvalRecordWireSchema).optional(),
});

export const applySafeRefactorArgsSchema = z
  .strictObject({
    workspacePath: nonEmptyTrimmedString("workspacePath"),
    tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
    operation: z.enum(REFACTOR_OPERATIONS),
    symbolId: nonEmptyTrimmedString("symbolId"),
    targetFile: nonEmptyTrimmedString("targetFile").optional(),
    preserveReExport: z.boolean().optional(),
    newName: z.string().min(1, "newName must be a non-empty string.").optional(),
    dryRun: z.boolean().optional(),
    expectedRevision: nonEmptyTrimmedString("expectedRevision").optional(),
    commitMessage: nonEmptyTrimmedString("commitMessage").optional(),
    allowProjectTestExecution: z.boolean().optional(),
    testExecutionReason: nonEmptyTrimmedString("testExecutionReason").optional(),
    approvedUnknowns: z.array(approvedUnknownStrictSchema).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.operation === "moveSymbol") {
      if (data.targetFile === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["targetFile"],
          message: "targetFile is required when operation is 'moveSymbol'.",
        });
      }
      if (data.newName !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["newName"],
          message: "newName is only allowed when operation is 'renameSymbol'.",
        });
      }
      return;
    }

    if (data.newName === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["newName"],
        message: "newName is required when operation is 'renameSymbol'.",
      });
    }
    if (data.targetFile !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["targetFile"],
        message: "targetFile is only allowed when operation is 'moveSymbol'.",
      });
    }
    if (data.preserveReExport !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["preserveReExport"],
        message: "preserveReExport is only allowed when operation is 'moveSymbol'.",
      });
    }
  });

export type ApplySafeRefactorArgs = z.infer<typeof applySafeRefactorArgsSchema>;
export type ListSymbolsArgs = z.infer<typeof listSymbolsArgsSchema>;
export type ListUnknownsArgs = z.infer<typeof listUnknownsArgsSchema>;
export type DependencySummaryArgs = z.infer<typeof dependencySummaryArgsSchema>;
export type FindReferencesArgs = z.infer<typeof findReferencesArgsSchema>;
export type GetEvidenceArgs = z.infer<typeof getEvidenceArgsSchema>;
export type OpenWorkspaceArgs = z.infer<typeof openWorkspaceArgsSchema>;
export type GenerateRefactorPlanArgs = z.infer<typeof generateRefactorPlanArgsSchema>;
