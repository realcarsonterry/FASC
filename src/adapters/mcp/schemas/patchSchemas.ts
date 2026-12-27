import { z } from "zod";
import {
  PATCH_EXECUTION_MODES,
  PATCH_INTENTS,
  deleteApprovalScopeStrictSchema,
  deleteApprovalScopeWireSchema,
  patchOperationsSchema,
  patchPolicySchema,
  verificationModeSchema,
} from "../../contracts/public.js";
import {
  alternativeVerificationSchema,
  managedServiceProfileSchema,
  nonEmptyTrimmedString,
  passEnvStrictSchema,
  passEnvWireSchema,
  publicApiModeSchema,
  testTargetStrictSchema,
  testTargetWireSchema,
  validatePublicApiScopeFields,
  validateTestExecutionFields,
  workspacePathTransformSchema,
} from "./common.js";
import {
  dependencyStrategyStrictSchema,
  dependencyStrategyWireSchema,
} from "./refactorSchemas.js";

const verifiedPatchApprovalScopeWireSchema = z.strictObject({
  operation: z.literal("verifiedPatch"),
  planFingerprint: z.string().optional(),
  touchedFiles: z.array(z.string()).optional(),
});

const patchApprovalScopeWireSchema = z.discriminatedUnion("operation", [
  verifiedPatchApprovalScopeWireSchema,
  deleteApprovalScopeWireSchema,
]);

const patchApprovalRecordWireSchema = z.strictObject({
  unknownId: z.string(),
  sourceFingerprint: z.string(),
  scope: patchApprovalScopeWireSchema,
  approvedBy: z.string(),
  reason: z.string(),
  approvedAt: z.string().optional(),
});

/**
 * MCP shell for `apply_verified_patch`.
 *
 * `operations` is the shared discriminated union imported from `adapters/contracts/`;
 * the advertised JSON Schema therefore keeps every branch condition (`oneOf` +
 * per-branch `required` + `additionalProperties: false`) instead of the previous flat
 * object that silently accepted every combination.
 */
export const applyVerifiedPatchWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  mode: z.enum(PATCH_EXECUTION_MODES).optional(),
  intent: z.enum(PATCH_INTENTS).optional(),
  operations: patchOperationsSchema,
  policy: patchPolicySchema.optional(),
  dryRun: z.boolean().optional(),
  expectedRevision: z.string().optional(),
  commitMessage: z.string().optional(),
  allowProjectTestExecution: z.boolean().optional(),
  allowLocalToolchainExecution: z.boolean().optional(),
  allowCandidateBuildExecution: z.boolean().optional(),
  allowManagedServiceExecution: z.boolean().optional(),
  typecheckEngine: z.enum(["builtin", "local"]).optional(),
  testExecutionReason: z.string().optional(),
  verificationMode: verificationModeSchema.optional(),
  requireFullToolchain: z.boolean().optional(),
  passEnv: passEnvWireSchema,
  testTarget: testTargetWireSchema.optional(),
  serviceProfile: managedServiceProfileSchema.optional(),
  alternativeVerification: alternativeVerificationSchema,
  dependencyStrategy: dependencyStrategyWireSchema.optional(),
  approvedUnknowns: z.array(patchApprovalRecordWireSchema).optional(),
  publicApiMode: publicApiModeSchema,
  entryFiles: z.array(z.string()).optional(),
});

const verifiedPatchApprovalScopeStrictSchema = z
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

const patchApprovalScopeStrictSchema = z.discriminatedUnion("operation", [
  verifiedPatchApprovalScopeStrictSchema,
  deleteApprovalScopeStrictSchema,
]);

const patchApprovalRecordStrictSchema = z.strictObject({
  unknownId: nonEmptyTrimmedString("unknownId"),
  sourceFingerprint: nonEmptyTrimmedString("sourceFingerprint"),
  scope: patchApprovalScopeStrictSchema,
  approvedBy: nonEmptyTrimmedString("approvedBy"),
  reason: nonEmptyTrimmedString("reason"),
  approvedAt: nonEmptyTrimmedString("approvedAt").optional(),
});

export const applyVerifiedPatchArgsSchema = z
  .strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  projectId: nonEmptyTrimmedString("projectId").optional(),
  tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
  mode: z.enum(PATCH_EXECUTION_MODES).optional(),
  intent: z.enum(PATCH_INTENTS).optional(),
  operations: patchOperationsSchema,
  policy: patchPolicySchema.optional(),
  dryRun: z.boolean().optional(),
  expectedRevision: nonEmptyTrimmedString("expectedRevision").optional(),
  commitMessage: nonEmptyTrimmedString("commitMessage").optional(),
  allowProjectTestExecution: z.boolean().optional(),
  allowLocalToolchainExecution: z.boolean().optional(),
  allowCandidateBuildExecution: z.boolean().optional(),
  allowManagedServiceExecution: z.boolean().optional(),
  typecheckEngine: z.enum(["builtin", "local"]).optional(),
  testExecutionReason: nonEmptyTrimmedString("testExecutionReason").optional(),
  verificationMode: verificationModeSchema.optional(),
  requireFullToolchain: z.boolean().optional(),
  passEnv: passEnvStrictSchema,
  testTarget: testTargetStrictSchema.optional(),
  serviceProfile: managedServiceProfileSchema.optional(),
  alternativeVerification: alternativeVerificationSchema,
    dependencyStrategy: dependencyStrategyStrictSchema.optional(),
    approvedUnknowns: z.array(patchApprovalRecordStrictSchema).optional(),
    publicApiMode: publicApiModeSchema,
    entryFiles: z.array(workspacePathTransformSchema).optional(),
  })
  .superRefine((data, ctx) => {
    validatePublicApiScopeFields(data, ctx);
    validateTestExecutionFields(data, ctx);
  });

export type ApplyVerifiedPatchArgs = z.infer<typeof applyVerifiedPatchArgsSchema>;

export const describePatchContractWireSchema = z.strictObject({
  candidateOperations: z
    .unknown()
    .optional()
    .describe(
      "Optional candidate `operations` value to validate against the shared patch contract; when supplied the response adds structured JSON-Pointer issues.",
    ),
});

export const describePatchContractArgsSchema = describePatchContractWireSchema;

export type DescribePatchContractArgs = z.infer<typeof describePatchContractArgsSchema>;

export const getPatchFingerprintWireSchema = z.strictObject({
  workspacePath: z.string(),
  filePath: z.string(),
});

export const getPatchFingerprintArgsSchema = z.strictObject({
  workspacePath: nonEmptyTrimmedString("workspacePath"),
  filePath: nonEmptyTrimmedString("filePath"),
});

export type GetPatchFingerprintArgs = z.infer<typeof getPatchFingerprintArgsSchema>;
