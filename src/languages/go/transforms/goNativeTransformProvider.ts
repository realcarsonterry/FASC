import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  ApplyTransformPlanInput,
  MoveSymbolTransformPlan,
  NativeTransformProviderPort,
  PlanMoveSymbolInput,
  PlanRenameSymbolInput,
  RefactoringError,
  RenameSymbolTransformPlan,
  TransformReceipt,
} from "../../contracts/public.js";
import type { GoBuildConditionsInput } from "../runtime/buildConstraints.js";
import { GO_LANGUAGE_ID } from "../runtime/goModParser.js";
import { applyGoTransformPlan } from "./goRenameApplier.js";
import { planGoRenameSymbol } from "./goRenamePlanner.js";

export interface GoNativeTransformOptions {
  readonly buildConditions?: GoBuildConditionsInput;
}

export function createGoNativeTransformProvider(
  runtime: TreeSitterRuntime,
  options?: GoNativeTransformOptions,
): NativeTransformProviderPort {
  return {
    languageId: GO_LANGUAGE_ID,
    executionTier: "tier0_static",

    async planMoveSymbol(
      input: PlanMoveSymbolInput,
    ): Promise<Result<MoveSymbolTransformPlan, RefactoringError>> {
      return Promise.resolve(
        err({
          code: "TRANSFORM_UNSUPPORTED",
          message:
            "Go native 'moveSymbol' is not supported yet (reserved for 15B); use 'verifiedPatch' instead.",
          evidence: { symbolId: input.symbolId },
        }),
      );
    },

    async planRenameSymbol(
      input: PlanRenameSymbolInput,
    ): Promise<Result<RenameSymbolTransformPlan, RefactoringError>> {
      return planGoRenameSymbol(runtime, input, options?.buildConditions);
    },

    async applyTransformPlan(
      input: ApplyTransformPlanInput,
    ): Promise<Result<TransformReceipt, RefactoringError>> {
      return applyGoTransformPlan(runtime, input);
    },
  };
}
