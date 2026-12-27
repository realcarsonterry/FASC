import { z } from "zod";
import {
  compositeApprovalScopeSchema,
  compositeChangesetStrictSchema,
  compositeChangesetWireSchema,
  structuralGoalStrictSchema,
  structuralGoalWireSchema,
  verificationModeSchema,
} from "../../contracts/public.js";
import {
  REFACTOR_OPERATIONS,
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

const DEPENDENCY_STRATEGY_KINDS = ["none", "node-path-readonly", "explicit-install"] as const;
const SUPPORTED_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn"] as const;

const dependencyInstallAuthWireSchema = z.strictObject({
  grantedBy: z.string(),
  scope: z.literal("worktree_dependency_install"),
  allowOfflineInstallOnly: z.boolean(),
});

export const dependencyStrategyWireSchema = z.strictObject({
  kind: z.enum(DEPENDENCY_STRATEGY_KINDS),
  includeTypeRoots: z.boolean().optional(),
  packageManager: z.enum(SUPPORTED_PACKAGE_MANAGERS).optional(),
  authorization: dependencyInstallAuthWireSchema.optional(),
});

const dependencyInstallAuthStrictSchema = z.strictObject({
  grantedBy: nonEmptyTrimmedString("dependencyStrategy.authorization.grantedBy"),
  scope: z.literal("worktree_dependency_install"),
  allowOfflineInstallOnly: z.boolean(),
});

export const dependencyStrategyStrictSchema = z
  .strictObject({
    kind: z.enum(DEPENDENCY_STRATEGY_KINDS),
    includeTypeRoots: z.boolean().optional(),
    packageManager: z.enum(SUPPORTED_PACKAGE_MANAGERS).optional(),
    authorization: dependencyInstallAuthStrictSchema.optional(),
  })
  .superRefine((strategy, ctx) => {
    if (strategy.kind === "explicit-install") {
      if (strategy.packageManager === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["packageManager"],
          message: "packageManager is required when dependencyStrategy.kind is 'explicit-install'.",
        });
      }
      if (strategy.includeTypeRoots !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["includeTypeRoots"],
          message: "includeTypeRoots is only allowed when dependencyStrategy.kind is 'node-path-readonly'.",
        });
      }
      return;
    }

    if (strategy.packageManager !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["packageManager"],
        message: "packageManager is only allowed when dependencyStrategy.kind is 'explicit-install'.",
      });
    }
    if (strategy.authorization !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["authorization"],
        message: "authorization is only allowed when dependencyStrategy.kind is 'explicit-install'.",
      });
    }
    if (strategy.kind === "none" && strategy.includeTypeRoots !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["includeTypeRoots"],
        message: "includeTypeRoots is only allowed when dependencyStrategy.kind is 'node-path-readonly'.",
      });
    }
  });

const REFACTOR_APPROVAL_OPERATIONS = ["moveSymbol", "renameSymbol"] as const;

const approvalScopeWireSchema = z.strictObject({
  operation: z.enum(REFACTOR_APPROVAL_OPERATIONS),
  symbolId: z.string(),
  sourceFile: z.string(),
  targetFile: z.string().optional(),
  newName: z.string().optional(),
});

const approvalRecordWireSchema = z.strictObject({
  unknownId: z.string(),
  sourceFingerprint: z.string(),
  scope: z.union([approvalScopeWireSchema, compositeApprovalScopeSchema]),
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
    compositeApprovalScopeSchema,
  ]),
  approvedBy: nonEmptyTrimmedString("approvedBy"),
  reason: nonEmptyTrimmedString("reason"),
  approvedAt: nonEmptyTrimmedString("approvedAt").optional(),
});

const moveClosureOptionsWireSchema = z.strictObject({
  includePrivateDependencies: z.boolean(),
  maxSymbols: z.number(),
});

const moveClosureOptionsStrictSchema = z.strictObject({
  includePrivateDependencies: z.boolean(),
  maxSymbols: z.number().int().positive().max(50),
});

export const applySafeRefactorWireSchema = z.strictObject({
  workspacePath: z.string(),
  projectId: z.string().optional(),
  tsconfigPath: z.string().optional(),
  operation: z.enum(REFACTOR_OPERATIONS),
  symbolId: z.string().optional(),
  targetFile: z.string().optional(),
  preserveReExport: z.boolean().optional(),
  closure: moveClosureOptionsWireSchema.optional(),
  allowPlainClass: z.boolean().optional(),
  newName: z.string().optional(),
  compositeChangeset: compositeChangesetWireSchema.optional(),
  structuralGoal: structuralGoalWireSchema.optional(),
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
  approvedUnknowns: z.array(approvalRecordWireSchema).optional(),
  publicApiMode: publicApiModeSchema,
  entryFiles: z.array(z.string()).optional(),
});

function rejectForbiddenFields(
  fields: readonly (readonly [string, unknown])[],
  ctx: z.RefinementCtx,
  messageFor: (field: string) => string,
): void {
  for (const [field, value] of fields) {
    if (value !== undefined) {
      ctx.addIssue({ code: "custom", path: [field], message: messageFor(field) });
    }
  }
}

function validateCompositeOperationFields(
  data: {
    readonly symbolId?: string | undefined;
    readonly targetFile?: string | undefined;
    readonly preserveReExport?: boolean | undefined;
    readonly closure?: unknown;
    readonly allowPlainClass?: boolean | undefined;
    readonly newName?: string | undefined;
    readonly compositeChangeset?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.compositeChangeset === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["compositeChangeset"],
      message: "compositeChangeset is required when operation is 'compositeChangeset'.",
    });
  }
  rejectForbiddenFields(
    [
      ["symbolId", data.symbolId],
      ["targetFile", data.targetFile],
      ["preserveReExport", data.preserveReExport],
      ["closure", data.closure],
      ["allowPlainClass", data.allowPlainClass],
      ["newName", data.newName],
    ],
    ctx,
    (field) => `${field} is not allowed when operation is 'compositeChangeset'.`,
  );
}

function validateOperationSpecificFields(
  data: {
    readonly operation: (typeof REFACTOR_OPERATIONS)[number];
    readonly symbolId?: string | undefined;
    readonly targetFile?: string | undefined;
    readonly preserveReExport?: boolean | undefined;
    readonly closure?: { readonly includePrivateDependencies: boolean; readonly maxSymbols: number } | undefined;
    readonly allowPlainClass?: boolean | undefined;
    readonly newName?: string | undefined;
    readonly compositeChangeset?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.operation === "compositeChangeset") {
    validateCompositeOperationFields(data, ctx);
    return;
  }
  if (data.symbolId === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["symbolId"],
      message: `symbolId is required when operation is '${data.operation}'.`,
    });
  }
  if (data.compositeChangeset !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["compositeChangeset"],
      message: "compositeChangeset is only allowed when operation is 'compositeChangeset'.",
    });
  }
  if (data.operation === "moveSymbol") {
    if (data.targetFile === undefined) {
      ctx.addIssue({ code: "custom", path: ["targetFile"], message: "targetFile is required when operation is 'moveSymbol'." });
    }
    if (data.newName !== undefined) {
      ctx.addIssue({ code: "custom", path: ["newName"], message: "newName is only allowed when operation is 'renameSymbol'." });
    }
    return;
  }
  if (data.newName === undefined) {
    ctx.addIssue({ code: "custom", path: ["newName"], message: "newName is required when operation is 'renameSymbol'." });
  }
  rejectForbiddenFields(
    [
      ["targetFile", data.targetFile],
      ["preserveReExport", data.preserveReExport],
      ["closure", data.closure],
      ["allowPlainClass", data.allowPlainClass],
    ],
    ctx,
    (field) => `${field} is only allowed when operation is 'moveSymbol'.`,
  );
}

export const applySafeRefactorArgsSchema = z
  .strictObject({
    workspacePath: nonEmptyTrimmedString("workspacePath"),
    projectId: nonEmptyTrimmedString("projectId").optional(),
    tsconfigPath: nonEmptyTrimmedString("tsconfigPath").optional(),
    operation: z.enum(REFACTOR_OPERATIONS),
    symbolId: nonEmptyTrimmedString("symbolId").optional(),
    targetFile: nonEmptyTrimmedString("targetFile").optional(),
    preserveReExport: z.boolean().optional(),
    closure: moveClosureOptionsStrictSchema.optional(),
    allowPlainClass: z.boolean().optional(),
    newName: z.string().min(1, "newName must be a non-empty string.").optional(),
    compositeChangeset: compositeChangesetStrictSchema.optional(),
    structuralGoal: structuralGoalStrictSchema.optional(),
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
    approvedUnknowns: z.array(approvedUnknownStrictSchema).optional(),
    publicApiMode: publicApiModeSchema,
    entryFiles: z.array(workspacePathTransformSchema).optional(),
  })
  .superRefine((data, ctx) => {
    validateOperationSpecificFields(data, ctx);
    validatePublicApiScopeFields(data, ctx);
    validateTestExecutionFields(data, ctx);
  });

export type ApplySafeRefactorArgs = z.infer<typeof applySafeRefactorArgsSchema>;
