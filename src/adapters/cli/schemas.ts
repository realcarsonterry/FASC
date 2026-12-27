import { z } from "zod";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import {
  compositeApprovalScopeSchema,
  deleteApprovalScopeStrictSchema,
  graphViewSchema,
  unknownsLimitSchema,
} from "../contracts/public.js";

const workspacePathSchema = z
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

export const workspaceCommandArgsSchema = z.object({
  workspace: z.string().trim().min(1, "Workspace path must be a non-empty string."),
  project: z.string().trim().min(1, "projectId (--project) must be non-empty when provided.").optional(),
  tsconfig: z.string().trim().min(1, "tsconfig path must be non-empty when provided.").optional(),
  json: z.boolean().default(false),
});

export type WorkspaceCommandArgs = z.infer<typeof workspaceCommandArgsSchema>;

export const analyzeCommandArgsSchema = workspaceCommandArgsSchema.extend({
  view: graphViewSchema.optional(),
  unknownsLimit: unknownsLimitSchema.optional(),
  onlyBlocking: z.boolean().default(false),
});

export type AnalyzeCommandArgs = z.infer<typeof analyzeCommandArgsSchema>;

const DOCTOR_DEPENDENCY_STRATEGIES = ["none", "node-path-readonly", "explicit-install"] as const;
const DOCTOR_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn"] as const;

export const doctorCommandArgsSchema = workspaceCommandArgsSchema.extend({
  explainGates: z.boolean().default(false),
  dependencyStrategy: z.enum(DOCTOR_DEPENDENCY_STRATEGIES).optional(),
  packageManager: z.enum(DOCTOR_PACKAGE_MANAGERS).optional(),
  allowInstall: z.boolean().default(false),
  allowOnlineInstall: z.boolean().default(false),
  allowExec: z.boolean().default(false),
  allowLocalToolchain: z.boolean().default(false),
  typecheckEngine: z.enum(["builtin", "local"]).optional(),
  publicApiMode: z.string().trim().min(1).optional(),
  entryFiles: z.array(z.string().trim().min(1)).optional(),
});

export type DoctorCommandArgs = z.infer<typeof doctorCommandArgsSchema>;

const sarifOptionSchema = z
  .array(z.string().trim().min(1, "SARIF path (--sarif) must be a non-empty string."))
  .max(20)
  .optional();

const TYPECHECK_ENGINES = ["builtin", "local"] as const;

export const verifyCommandArgsSchema = workspaceCommandArgsSchema.extend({
  allowExec: z.boolean().default(false),
  allowLocalToolchain: z.boolean().default(false),
  typecheckEngine: z.enum(TYPECHECK_ENGINES).optional(),
  publicApiMode: z.string().trim().min(1).optional(),
  entryFiles: z.array(z.string().trim().min(1)).optional(),
});

export type VerifyCommandArgs = z.infer<typeof verifyCommandArgsSchema>;

export const planCommandArgsSchema = workspaceCommandArgsSchema.extend({
  sarif: sarifOptionSchema,
});

export type PlanCommandArgs = z.infer<typeof planCommandArgsSchema>;

export const assessCommandArgsSchema = workspaceCommandArgsSchema.extend({
  sinceDays: z.number().int().min(1).max(3650).optional(),
  moduleDepth: z.number().int().min(1).max(6).optional(),
  sarif: sarifOptionSchema,
  includeDeadCode: z.boolean().default(false),
});

export type AssessCommandArgs = z.infer<typeof assessCommandArgsSchema>;

export const sliceCommandArgsSchema = workspaceCommandArgsSchema.extend({
  file: workspacePathSchema,
  symbol: z.string().trim().min(1, "SymbolId (--symbol) must be non-empty when provided.").optional(),
  maxConsumers: z.number().int().min(1).max(200).optional(),
});

export type SliceCommandArgs = z.infer<typeof sliceCommandArgsSchema>;

const moveApprovalScopeSchema = z.object({
  operation: z.literal("moveSymbol"),
  symbolId: z.string().trim().min(1, "Approval scope.symbolId must be non-empty."),
  sourceFile: workspacePathSchema,
  targetFile: workspacePathSchema,
});

const renameApprovalScopeSchema = z.object({
  operation: z.literal("renameSymbol"),
  symbolId: z.string().trim().min(1, "Approval scope.symbolId must be non-empty."),
  sourceFile: workspacePathSchema,
  newName: z.string().trim().min(1, "Approval scope.newName must be non-empty."),
});

const verifiedPatchApprovalScopeSchema = z
  .object({
    operation: z.literal("verifiedPatch"),
    planFingerprint: z.string().trim().min(1, "Approval scope.planFingerprint must be non-empty.").optional(),
    touchedFiles: z.array(workspacePathSchema).min(1).optional(),
  })
  .superRefine((scope, ctx) => {
    if (scope.planFingerprint === undefined && scope.touchedFiles === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "verifiedPatch approval scope must specify planFingerprint or touchedFiles.",
      });
    }
  });

export const unknownApprovalRecordSchema = z.object({
  unknownId: z.string().trim().min(1, "Approval unknownId must be non-empty."),
  sourceFingerprint: z.string().trim().min(1, "Approval sourceFingerprint must be non-empty."),
  scope: z.discriminatedUnion("operation", [
    moveApprovalScopeSchema,
    renameApprovalScopeSchema,
    compositeApprovalScopeSchema,
    verifiedPatchApprovalScopeSchema,
    deleteApprovalScopeStrictSchema,
  ]),
  approvedBy: z.string().trim().min(1, "Approval approvedBy must be non-empty."),
  reason: z.string().trim().min(1, "Approval reason must be non-empty."),
  approvedAt: z.string().trim().min(1).optional(),
});

const DEPENDENCY_STRATEGY_KINDS = ["none", "node-path-readonly", "explicit-install"] as const;
const SUPPORTED_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn"] as const;

const sharedRefactorCommandArgsSchema = workspaceCommandArgsSchema.extend({
  symbol: z.string().trim().min(1, "SymbolId (--symbol) must be a non-empty string."),
  dryRun: z.boolean().default(false),
  allowExec: z.boolean().default(false),
  allowLocalToolchain: z.boolean().default(false),
  typecheckEngine: z.enum(TYPECHECK_ENGINES).optional(),
  dependencyStrategy: z.enum(DEPENDENCY_STRATEGY_KINDS).default("none"),
  packageManager: z.enum(SUPPORTED_PACKAGE_MANAGERS).optional(),
  allowInstall: z.boolean().default(false),
  allowOnlineInstall: z.boolean().default(false),
  expectedRevision: z.string().trim().min(1, "Expected revision must be non-empty.").optional(),
  commitMessage: z.string().trim().min(1, "Commit message must be non-empty.").optional(),
  approveUnknown: z.array(z.string()).default([]),
  publicApiMode: z.string().trim().min(1).optional(),
  entryFiles: z.array(z.string().trim().min(1)).optional(),
});

function validateRefactorDependencyOptions(
  data: {
    readonly dependencyStrategy: (typeof DEPENDENCY_STRATEGY_KINDS)[number];
    readonly packageManager?: (typeof SUPPORTED_PACKAGE_MANAGERS)[number] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.dependencyStrategy === "explicit-install" && data.packageManager === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["packageManager"],
      message: "--package-manager <npm|pnpm|yarn> is required when --dependency-strategy is 'explicit-install'.",
    });
  }
  if (data.dependencyStrategy !== "explicit-install" && data.packageManager !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["packageManager"],
      message: "--package-manager is only allowed when --dependency-strategy is 'explicit-install'.",
    });
  }
}

export const refactorMoveCommandArgsSchema = sharedRefactorCommandArgsSchema
  .extend({
    to: z.string().trim().min(1, "Target file (--to) must be a non-empty string."),
    preserveReExport: z.boolean().default(true),
    includePrivateClosure: z.boolean().default(false),
    closureMaxSymbols: z.coerce
      .number()
      .int("closure-max-symbols must be an integer.")
      .positive("closure-max-symbols must be a positive integer.")
      .max(50, "closure-max-symbols must be <= 50.")
      .optional(),
    allowPlainClass: z.boolean().default(false),
  })
  .superRefine(validateRefactorDependencyOptions);

export type RefactorMoveCommandArgs = z.infer<typeof refactorMoveCommandArgsSchema>;

export const refactorRenameCommandArgsSchema = sharedRefactorCommandArgsSchema
  .extend({
    newName: z.string().min(1, "New symbol name (--new-name) must be a non-empty string."),
  })
  .superRefine(validateRefactorDependencyOptions);

export type RefactorRenameCommandArgs = z.infer<typeof refactorRenameCommandArgsSchema>;

export const refactorExtractCommandArgsSchema = sharedRefactorCommandArgsSchema
  .extend({
    name: z.string().min(1, "Extracted function name (--name) must be a non-empty string."),
    startLine: z.coerce.number().int("start-line must be an integer.").positive("start-line must be >= 1."),
    endLine: z.coerce.number().int("end-line must be an integer.").positive("end-line must be >= 1."),
    method: z.string().trim().min(1, "Method name (--method) must be non-empty when provided.").optional(),
    verifyComplexityDrop: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    validateRefactorDependencyOptions(data, ctx);
    if (data.endLine < data.startLine) {
      ctx.addIssue({
        code: "custom",
        path: ["endLine"],
        message: "--end-line must be >= --start-line.",
      });
    }
  });

export type RefactorExtractCommandArgs = z.infer<typeof refactorExtractCommandArgsSchema>;

export const setupCommandArgsSchema = z
  .object({
    clients: z
      .array(z.string().trim().min(1, "Client name (--client) must be a non-empty string."))
      .min(1, "At least one --client <name> must be provided."),
    configPath: z
      .string()
      .trim()
      .min(1, "Config path (--config-path) must be non-empty when provided.")
      .optional(),
    dryRun: z.boolean().default(false),
    overwriteExisting: z.boolean().default(false),
    json: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.configPath !== undefined && data.clients.length > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["configPath"],
        message: "--config-path can only be used with a single --client target.",
      });
    }
  });

export type SetupCommandArgs = z.infer<typeof setupCommandArgsSchema>;
