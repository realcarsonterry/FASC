import { z } from "zod";
import { nonEmptyTrimmedString, workspacePathTransformSchema } from "./common.js";
import {
  dependencyStrategyStrictSchema,
  dependencyStrategyWireSchema,
} from "./refactorSchemas.js";

const PATCH_EXECUTION_MODES = ["refactor", "lock_behavior"] as const;
const PATCH_INTENTS = [
  "extract_function",
  "split_module",
  "decouple_class",
  "decouple_state",
  "break_cycle",
  "add_characterization_tests",
  "general_refactor",
] as const;
const PATCH_OPERATION_KINDS = ["create", "replace_full", "edit_hunks", "delete"] as const;

const patchHunkWireSchema = z.strictObject({
  oldText: z.string(),
  newText: z.string(),
});

// Flat strictObject (no oneOf/anyOf) for broad MCP client JSON Schema compatibility.
const patchOperationWireSchema = z.strictObject({
  kind: z.enum(PATCH_OPERATION_KINDS),
  path: z.string(),
  content: z.string().optional(),
  expectedBeforeFingerprint: z.string().optional(),
  hunks: z.array(patchHunkWireSchema).optional(),
});

const patchPolicyWireSchema = z.strictObject({
  maxFiles: z.number().optional(),
  maxTotalChangedLines: z.number().optional(),
  allowDeleteFiles: z.boolean().optional(),
  allowTestFileEdits: z.boolean().optional(),
});

const patchApprovalScopeWireSchema = z.strictObject({
  operation: z.literal("verifiedPatch"),
  planFingerprint: z.string().optional(),
  touchedFiles: z.array(z.string()).optional(),
});

const patchApprovalRecordWireSchema = z.strictObject({
  unknownId: z.string(),
  sourceFingerprint: z.string(),
  scope: patchApprovalScopeWireSchema,
  approvedBy: z.string(),
  reason: z.string(),
  approvedAt: z.string().optional(),
});

export const applyVerifiedPatchWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  mode: z.enum(PATCH_EXECUTION_MODES).optional(),
  intent: z.enum(PATCH_INTENTS).optional(),
  operations: z.array(patchOperationWireSchema),
  policy: patchPolicyWireSchema.optional(),
  dryRun: z.boolean().optional(),
  expectedRevision: z.string().optional(),
  commitMessage: z.string().optional(),
  allowProjectTestExecution: z.boolean().optional(),
  testExecutionReason: z.string().optional(),
  dependencyStrategy: dependencyStrategyWireSchema.optional(),
  approvedUnknowns: z.array(patchApprovalRecordWireSchema).optional(),
});

function validatePatchOperationFields(
  op: {
    readonly kind: (typeof PATCH_OPERATION_KINDS)[number];
    readonly content?: string | undefined;
    readonly expectedBeforeFingerprint?: string | undefined;
    readonly hunks?: readonly { readonly oldText: string; readonly newText: string }[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (op.kind === "create") {
    if (op.content === undefined) {
      ctx.addIssue({ code: "custom", path: ["content"], message: "content is required for 'create'." });
    }
    if (op.expectedBeforeFingerprint !== undefined || op.hunks !== undefined) {
      ctx.addIssue({ code: "custom", message: "expectedBeforeFingerprint and hunks are forbidden for 'create'." });
    }
    return;
  }

  if (op.expectedBeforeFingerprint === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["expectedBeforeFingerprint"],
      message: `expectedBeforeFingerprint is required for '${op.kind}'.`,
    });
  }
  if (op.kind === "replace_full") {
    if (op.content === undefined) {
      ctx.addIssue({ code: "custom", path: ["content"], message: "content is required for 'replace_full'." });
    }
    if (op.hunks !== undefined) {
      ctx.addIssue({ code: "custom", path: ["hunks"], message: "hunks is forbidden for 'replace_full'." });
    }
    return;
  }
  if (op.kind === "edit_hunks") {
    if (op.hunks === undefined || op.hunks.length === 0) {
      ctx.addIssue({ code: "custom", path: ["hunks"], message: "non-empty hunks array is required for 'edit_hunks'." });
    }
    if (op.content !== undefined) {
      ctx.addIssue({ code: "custom", path: ["content"], message: "content is forbidden for 'edit_hunks'." });
    }
    return;
  }
  if (op.content !== undefined || op.hunks !== undefined) {
    ctx.addIssue({ code: "custom", message: "content and hunks are forbidden for 'delete'." });
  }
}

const patchOperationStrictSchema = z
  .strictObject({
    kind: z.enum(PATCH_OPERATION_KINDS),
    path: nonEmptyTrimmedString("operation.path"),
    content: z.string().optional(),
    expectedBeforeFingerprint: nonEmptyTrimmedString("operation.expectedBeforeFingerprint").optional(),
    hunks: z.array(patchHunkWireSchema).optional(),
  })
  .superRefine(validatePatchOperationFields);

const patchPolicyStrictSchema = z.strictObject({
  maxFiles: z.number().int().positive().optional(),
  maxTotalChangedLines: z.number().int().positive().optional(),
  allowDeleteFiles: z.boolean().optional(),
  allowTestFileEdits: z.boolean().optional(),
});

const patchApprovalScopeStrictSchema = z
  .strictObject({
    operation: z.literal("verifiedPatch"),
    planFingerprint: nonEmptyTrimmedString("scope.planFingerprint").optional(),
    touchedFiles: z.array(workspacePathTransformSchema).min(1).optional(),
  })
  .superRefine((scope, ctx) => {
    if (scope.planFingerprint === undefined && scope.touchedFiles === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "verifiedPatch approval scope must specify planFingerprint or touchedFiles.",
      });
    }
  });

const patchApprovalRecordStrictSchema = z.strictObject({
  unknownId: nonEmptyTrimmedString("unknownId"),
  sourceFingerprint: nonEmptyTrimmedString("sourceFingerprint"),
  scope: patchApprovalScopeStrictSchema,
  approvedBy: nonEmptyTrimmedString("approvedBy"),
  reason: nonEmptyTrimmedString("reason"),
  approvedAt: nonEmptyTrimmedString("approvedAt").optional(),
});

export const applyVerifiedPatchArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  mode: z.enum(PATCH_EXECUTION_MODES).optional(),
  intent: z.enum(PATCH_INTENTS).optional(),
  operations: z.array(patchOperationStrictSchema).min(1, "operations must contain at least one entry."),
  policy: patchPolicyStrictSchema.optional(),
  dryRun: z.boolean().optional(),
  expectedRevision: nonEmptyTrimmedString("expectedRevision").optional(),
  commitMessage: nonEmptyTrimmedString("commitMessage").optional(),
  allowProjectTestExecution: z.boolean().optional(),
  testExecutionReason: nonEmptyTrimmedString("testExecutionReason").optional(),
  dependencyStrategy: dependencyStrategyStrictSchema.optional(),
  approvedUnknowns: z.array(patchApprovalRecordStrictSchema).optional(),
});

export type ApplyVerifiedPatchArgs = z.infer<typeof applyVerifiedPatchArgsSchema>;
