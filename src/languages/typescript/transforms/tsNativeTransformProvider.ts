import type {
  ApplyTransformPlanInput,
  ExtractFunctionTransformPlan,
  MoveSymbolTransformPlan,
  NativeTransformProviderPort,
  PlanExtractFunctionInput,
  PlanMoveSymbolInput,
  PlanRenameSymbolInput,
  RefactoringError,
  RenameSymbolTransformPlan,
  TransformReceipt,
} from "../../contracts/public.js";
import type { Result } from "../../../shared/result.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId } from "../../../shared/languageId.js";
import {
  applyTransformPlan,
  planExtractFunction,
  planMoveSymbol,
  planRenameSymbol,
} from "./planApplier.js";

function resolveTsLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID: LanguageId = resolveTsLanguageId();

export function createTypeScriptNativeTransformProvider(): NativeTransformProviderPort {
  return {
    languageId: TS_LANGUAGE_ID,
    executionTier: "tier0_static",
    async planMoveSymbol(
      input: PlanMoveSymbolInput,
    ): Promise<Result<MoveSymbolTransformPlan, RefactoringError>> {
      return Promise.resolve(planMoveSymbol(input));
    },
    async planRenameSymbol(
      input: PlanRenameSymbolInput,
    ): Promise<Result<RenameSymbolTransformPlan, RefactoringError>> {
      return Promise.resolve(planRenameSymbol(input));
    },
    async planExtractFunction(
      input: PlanExtractFunctionInput,
    ): Promise<Result<ExtractFunctionTransformPlan, RefactoringError>> {
      return Promise.resolve(planExtractFunction(input));
    },
    async applyTransformPlan(
      input: ApplyTransformPlanInput,
    ): Promise<Result<TransformReceipt, RefactoringError>> {
      return Promise.resolve(applyTransformPlan(input));
    },
  };
}
