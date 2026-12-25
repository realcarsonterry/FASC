import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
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
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import { planPythonMoveSymbol } from "./pythonMovePlanner.js";
import { applyPythonTransformPlan } from "./pythonRenameApplier.js";
import { planPythonRenameSymbol } from "./pythonRenamePlanner.js";

export function createPythonNativeTransformProvider(
  runtime: TreeSitterRuntime,
): NativeTransformProviderPort {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    executionTier: "tier0_static",

    async planMoveSymbol(
      input: PlanMoveSymbolInput,
    ): Promise<Result<MoveSymbolTransformPlan, RefactoringError>> {
      return planPythonMoveSymbol(runtime, input);
    },

    async planRenameSymbol(
      input: PlanRenameSymbolInput,
    ): Promise<Result<RenameSymbolTransformPlan, RefactoringError>> {
      return planPythonRenameSymbol(runtime, input);
    },

    async applyTransformPlan(
      input: ApplyTransformPlanInput,
    ): Promise<Result<TransformReceipt, RefactoringError>> {
      return applyPythonTransformPlan(runtime, input);
    },
  };
}
