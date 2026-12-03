import { z } from "zod";
import {
  REFACTOR_OPERATIONS,
  nonEmptyTrimmedString,
  workspacePathTransformSchema,
} from "./common.js";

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
