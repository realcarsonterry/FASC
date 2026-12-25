import { z } from "zod";
import type {
  MoveClosureOptions,
  PublicExportRenamePolicy,
} from "../../languages/contracts/public.js";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchFileOperationInput,
  PatchIntent,
} from "../../modules/patching/public.js";
import { parseSymbolId } from "../../shared/symbolId.js";
import type { SymbolId } from "../../shared/symbolId.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import {
  PATCH_EXECUTION_MODES,
  PATCH_INTENTS,
  patchOperationsSchema,
  patchPolicySchema,
} from "./patchOperations.js";

export const COMPOSITE_INTENTS = [
  "extract_function",
  "split_module",
  "decouple_class",
  "refactor",
] as const;
export type CompositeIntentContract = (typeof COMPOSITE_INTENTS)[number];

export const STRUCTURAL_GOAL_INTENTS = [
  "extract_function",
  "split_module",
  "decouple_class",
] as const;
export type StructuralGoalIntentContract = (typeof STRUCTURAL_GOAL_INTENTS)[number];

export const STRUCTURAL_GOAL_METRICS = [
  "max_complexity",
  "cycle_count",
  "cross_boundary_edges",
] as const;
export type StructuralGoalMetricContract = (typeof STRUCTURAL_GOAL_METRICS)[number];

const PUBLIC_EXPORT_RENAME_POLICIES = [
  "block",
  "defer_to_gate",
] as const satisfies readonly PublicExportRenamePolicy[];

export interface StructuralGoalContract {
  readonly intent: StructuralGoalIntentContract;
  readonly target: SymbolId;
  readonly metric: StructuralGoalMetricContract;
  readonly extractedSymbols?: readonly SymbolId[];
  readonly affectedModules?: readonly WorkspacePath[];
  readonly reportedBaseline?: number;
}

export type CompositeSubStepTransformContract =
  | {
      readonly kind: "verifiedPatch";
      readonly mode: PatchExecutionMode;
      readonly intent: PatchIntent;
      readonly operations: readonly PatchFileOperationInput[];
      readonly policy?: Partial<PatchBlastRadiusPolicy>;
    }
  | {
      readonly kind: "moveSymbol";
      readonly symbolId: string;
      readonly targetFile: string;
      readonly preserveReExport?: boolean;
      readonly closure?: MoveClosureOptions;
      readonly allowPlainClass?: boolean;
    }
  | {
      readonly kind: "renameSymbol";
      readonly symbolId: string;
      readonly newName: string;
      readonly publicExportPolicy?: PublicExportRenamePolicy;
    }
  | {
      readonly kind: "extractFunction";
      readonly symbolId: string;
      readonly methodName?: string;
      readonly newFunctionName: string;
      readonly startLine: number;
      readonly endLine: number;
    };

export interface CompositeChangeStepContract {
  readonly stepId: string;
  readonly dependsOn?: readonly string[];
  readonly transform: CompositeSubStepTransformContract;
}

export interface CompositeChangesetContract {
  readonly kind: "compositeChangeset";
  readonly intent: CompositeIntentContract;
  readonly steps: readonly CompositeChangeStepContract[];
  readonly structuralGoal?: StructuralGoalContract;
  readonly maxTotalChangedLines?: number;
  readonly maxTotalFiles?: number;
}

const nonEmptyString = (label: string) =>
  z.string().trim().min(1, `${label} must be a non-empty string.`);

const symbolIdStrictSchema = nonEmptyString("symbolId").transform((raw, ctx): SymbolId => {
  const parsed = parseSymbolId(raw);
  if (!parsed.ok) {
    ctx.addIssue({ code: "custom", message: parsed.error.message });
    return z.NEVER;
  }
  return parsed.value.raw;
});

const workspacePathStrictSchema = nonEmptyString("path").transform((raw, ctx): WorkspacePath => {
  const parsed = createWorkspacePath(raw);
  if (!parsed.ok) {
    ctx.addIssue({ code: "custom", message: parsed.error.message });
    return z.NEVER;
  }
  return parsed.value;
});

export const structuralGoalWireSchema = z.strictObject({
  intent: z.enum(STRUCTURAL_GOAL_INTENTS),
  target: z.string(),
  metric: z.enum(STRUCTURAL_GOAL_METRICS),
  extractedSymbols: z.array(z.string()).optional(),
  affectedModules: z.array(z.string()).optional(),
  reportedBaseline: z.number().optional(),
});

export const structuralGoalStrictSchema = z.strictObject({
  intent: z.enum(STRUCTURAL_GOAL_INTENTS),
  target: symbolIdStrictSchema,
  metric: z.enum(STRUCTURAL_GOAL_METRICS),
  extractedSymbols: z.array(symbolIdStrictSchema).optional(),
  affectedModules: z.array(workspacePathStrictSchema).optional(),
  reportedBaseline: z.number().finite().nonnegative().optional(),
});

const moveClosureWireSchema = z.strictObject({
  includePrivateDependencies: z.boolean(),
  maxSymbols: z.number(),
});

const moveClosureStrictSchema = z.strictObject({
  includePrivateDependencies: z.boolean(),
  maxSymbols: z.number().int().positive().max(50),
});

const compositeSubStepTransformWireSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("verifiedPatch"),
    mode: z.enum(PATCH_EXECUTION_MODES),
    intent: z.enum(PATCH_INTENTS),
    operations: patchOperationsSchema,
    policy: patchPolicySchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("moveSymbol"),
    symbolId: z.string(),
    targetFile: z.string(),
    preserveReExport: z.boolean().optional(),
    closure: moveClosureWireSchema.optional(),
    allowPlainClass: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("renameSymbol"),
    symbolId: z.string(),
    newName: z.string(),
    publicExportPolicy: z.enum(PUBLIC_EXPORT_RENAME_POLICIES).optional(),
  }),
  z.strictObject({
    kind: z.literal("extractFunction"),
    symbolId: z.string(),
    methodName: z.string().optional(),
    newFunctionName: z.string(),
    startLine: z.number(),
    endLine: z.number(),
  }),
]);

const compositeSubStepTransformStrictSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("verifiedPatch"),
    mode: z.enum(PATCH_EXECUTION_MODES),
    intent: z.enum(PATCH_INTENTS),
    operations: patchOperationsSchema,
    policy: patchPolicySchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("moveSymbol"),
    symbolId: nonEmptyString("transform.symbolId"),
    targetFile: nonEmptyString("transform.targetFile"),
    preserveReExport: z.boolean().optional(),
    closure: moveClosureStrictSchema.optional(),
    allowPlainClass: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("renameSymbol"),
    symbolId: nonEmptyString("transform.symbolId"),
    newName: nonEmptyString("transform.newName"),
    publicExportPolicy: z.enum(PUBLIC_EXPORT_RENAME_POLICIES).optional(),
  }),
  z.strictObject({
    kind: z.literal("extractFunction"),
    symbolId: nonEmptyString("transform.symbolId"),
    methodName: nonEmptyString("transform.methodName").optional(),
    newFunctionName: nonEmptyString("transform.newFunctionName"),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
  }),
]);

export const compositeChangesetWireSchema = z.strictObject({
  intent: z.enum(COMPOSITE_INTENTS),
  steps: z.array(
    z.strictObject({
      stepId: z.string(),
      dependsOn: z.array(z.string()).optional(),
      transform: compositeSubStepTransformWireSchema,
    }),
  ),
  structuralGoal: structuralGoalWireSchema.optional(),
  maxTotalChangedLines: z.number().optional(),
  maxTotalFiles: z.number().optional(),
});

export const compositeChangesetStrictSchema = z.strictObject({
  intent: z.enum(COMPOSITE_INTENTS),
  steps: z
    .array(
      z.strictObject({
        stepId: nonEmptyString("stepId"),
        dependsOn: z.array(nonEmptyString("dependsOn")).optional(),
        transform: compositeSubStepTransformStrictSchema,
      }),
    )
    .min(1, "compositeChangeset.steps must contain at least one step.")
    .max(20, "compositeChangeset.steps must contain at most 20 steps."),
  structuralGoal: structuralGoalStrictSchema.optional(),
  maxTotalChangedLines: z.number().int().positive().max(2000).optional(),
  maxTotalFiles: z.number().int().positive().max(50).optional(),
});

export type ParsedStructuralGoalArgs = z.infer<typeof structuralGoalStrictSchema>;
export type ParsedCompositeChangesetArgs = z.infer<typeof compositeChangesetStrictSchema>;

function normalizePatchPolicy(
  raw: z.infer<typeof patchPolicySchema> | undefined,
): Partial<PatchBlastRadiusPolicy> | undefined {
  if (raw === undefined) return undefined;
  return {
    ...(raw.maxFiles !== undefined ? { maxFiles: raw.maxFiles } : {}),
    ...(raw.maxTotalChangedLines !== undefined ? { maxTotalChangedLines: raw.maxTotalChangedLines } : {}),
    ...(raw.allowDeleteFiles !== undefined ? { allowDeleteFiles: raw.allowDeleteFiles } : {}),
    ...(raw.allowTestFileEdits !== undefined ? { allowTestFileEdits: raw.allowTestFileEdits } : {}),
  };
}

function normalizeStepTransform(
  raw: ParsedCompositeChangesetArgs["steps"][number]["transform"],
): CompositeSubStepTransformContract {
  if (raw.kind === "verifiedPatch") {
    const policy = normalizePatchPolicy(raw.policy);
    return {
      kind: "verifiedPatch",
      mode: raw.mode,
      intent: raw.intent,
      operations: raw.operations,
      ...(policy !== undefined ? { policy } : {}),
    };
  }
  if (raw.kind === "moveSymbol") {
    return {
      kind: "moveSymbol",
      symbolId: raw.symbolId,
      targetFile: raw.targetFile,
      ...(raw.preserveReExport !== undefined ? { preserveReExport: raw.preserveReExport } : {}),
      ...(raw.closure !== undefined ? { closure: raw.closure } : {}),
      ...(raw.allowPlainClass !== undefined ? { allowPlainClass: raw.allowPlainClass } : {}),
    };
  }
  if (raw.kind === "renameSymbol") {
    return {
      kind: "renameSymbol",
      symbolId: raw.symbolId,
      newName: raw.newName,
      ...(raw.publicExportPolicy !== undefined ? { publicExportPolicy: raw.publicExportPolicy } : {}),
    };
  }
  return {
    kind: "extractFunction",
    symbolId: raw.symbolId,
    ...(raw.methodName !== undefined ? { methodName: raw.methodName } : {}),
    newFunctionName: raw.newFunctionName,
    startLine: raw.startLine,
    endLine: raw.endLine,
  };
}

export function normalizeStructuralGoalContract(
  raw: ParsedStructuralGoalArgs,
): StructuralGoalContract {
  return {
    intent: raw.intent,
    target: raw.target,
    metric: raw.metric,
    ...(raw.extractedSymbols !== undefined ? { extractedSymbols: raw.extractedSymbols } : {}),
    ...(raw.affectedModules !== undefined ? { affectedModules: raw.affectedModules } : {}),
    ...(raw.reportedBaseline !== undefined ? { reportedBaseline: raw.reportedBaseline } : {}),
  };
}

export function normalizeCompositeChangesetContract(
  raw: ParsedCompositeChangesetArgs,
): CompositeChangesetContract {
  return {
    kind: "compositeChangeset",
    intent: raw.intent,
    steps: raw.steps.map((step) => ({
      stepId: step.stepId,
      ...(step.dependsOn !== undefined ? { dependsOn: step.dependsOn } : {}),
      transform: normalizeStepTransform(step.transform),
    })),
    ...(raw.structuralGoal !== undefined
      ? { structuralGoal: normalizeStructuralGoalContract(raw.structuralGoal) }
      : {}),
    ...(raw.maxTotalChangedLines !== undefined ? { maxTotalChangedLines: raw.maxTotalChangedLines } : {}),
    ...(raw.maxTotalFiles !== undefined ? { maxTotalFiles: raw.maxTotalFiles } : {}),
  };
}
