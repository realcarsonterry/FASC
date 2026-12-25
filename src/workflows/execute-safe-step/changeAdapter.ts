import type {
  NativeTransformProviderPort,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import { err } from "../../shared/result.js";
import type { EvidenceTargetSummary } from "../evidence/index.js";
import {
  buildCompositeFallbackTarget,
  prepareCompositeChangesetExecution,
} from "./compositeChangeExecutor.js";
import {
  adaptTransformPlanToPreparedStep,
  prepareNativeTransformExecution,
} from "./nativeTransformAdapter.js";
import {
  buildVerifiedPatchFallbackTarget,
  prepareVerifiedPatchExecution,
} from "./patchExecutorAdapter.js";
import type {
  ExecuteSafeRefactorPorts,
  RefactoringChangeAdapter,
} from "./ports.js";
import type { ExecuteSafeRefactorStepInput } from "./types.js";

export { adaptTransformPlanToPreparedStep };
export type {
  AppliedChangeResult,
  ApplyInWorktreeOptions,
  PreparedChangeExecution,
  PreparedChangeStep,
  RefactoringChangeAdapter,
} from "./ports.js";
export type { SafeRefactorPlanPayload, SafeRefactorReceiptPayload } from "./types.js";

function buildFallbackEvidenceTarget(input: ExecuteSafeRefactorStepInput): EvidenceTargetSummary {
  if (input.transform.kind === "compositeChangeset") {
    return buildCompositeFallbackTarget(input.transform);
  }
  if (input.transform.kind === "verifiedPatch") {
    return buildVerifiedPatchFallbackTarget(input.transform);
  }
  if (input.transform.kind === "moveSymbol") {
    return {
      symbolId: input.transform.symbolId,
      sourceFile: null,
      targetFile: null,
      preserveReExport: input.transform.preserveReExport ?? true,
    };
  }
  if (input.transform.kind === "extractFunction") {
    return {
      symbolId: input.transform.symbolId,
      sourceFile: null,
      targetFile: null,
      preserveReExport: null,
      newName: input.transform.newFunctionName,
    };
  }
  return {
    symbolId: input.transform.symbolId,
    sourceFile: null,
    targetFile: null,
    preserveReExport: null,
    newName: input.transform.newName,
  };
}

function resolveNativeTransformProvider(
  ports: ExecuteSafeRefactorPorts,
  projectUnit: ProjectUnitDescriptor,
): NativeTransformProviderPort | null {
  if (ports.getNativeTransformProvider !== undefined) {
    return ports.getNativeTransformProvider(projectUnit.language);
  }
  if (
    ports.planMoveSymbol === undefined ||
    ports.planRenameSymbol === undefined ||
    ports.applyTransformPlan === undefined
  ) {
    return null;
  }
  const { planMoveSymbol, planRenameSymbol, applyTransformPlan } = ports;
  return {
    languageId: projectUnit.language,
    executionTier: "tier0_static",
    planMoveSymbol: async (req) => Promise.resolve(planMoveSymbol(req)),
    planRenameSymbol: async (req) => Promise.resolve(planRenameSymbol(req)),
    applyTransformPlan: async (req) => Promise.resolve(applyTransformPlan(req)),
  };
}

export function createRefactoringChangeAdapter(
  ports: ExecuteSafeRefactorPorts,
): RefactoringChangeAdapter {
  return {
    buildFallbackTarget: buildFallbackEvidenceTarget,
    async prepare(input, projectUnit) {
      const capabilities = ports.getLanguageCapabilities?.(projectUnit.language);
      if (input.transform.kind === "compositeChangeset") {
        if (capabilities?.capabilities.verified_patch.status === "unsupported") {
          return err({
            code: "CAPABILITY_UNSUPPORTED",
            message: `Language '${projectUnit.language}' does not support composite write transactions (read-only capability only).`,
          });
        }
        return prepareCompositeChangesetExecution(
          ports,
          input,
          input.transform,
          projectUnit,
          resolveNativeTransformProvider(ports, projectUnit),
        );
      }
      if (input.transform.kind === "verifiedPatch") {
        if (capabilities?.capabilities.verified_patch.status === "unsupported") {
          return err({
            code: "CAPABILITY_UNSUPPORTED",
            message: `Language '${projectUnit.language}' does not support 'verified_patch' write transactions (read-only capability only).`,
          });
        }
        return prepareVerifiedPatchExecution(ports, input, input.transform, projectUnit);
      }
      const provider = resolveNativeTransformProvider(ports, projectUnit);
      if (provider === null) {
        const supportsPatch = capabilities?.capabilities.verified_patch.status !== "unsupported";
        return err({
          code: "CAPABILITY_UNSUPPORTED",
          message: supportsPatch
            ? `Language '${projectUnit.language}' does not support native '${input.transform.kind}'; use 'verifiedPatch' instead.`
            : `Language '${projectUnit.language}' does not support native '${input.transform.kind}' or write transactions (read-only capability only).`,
        });
      }
      return prepareNativeTransformExecution(provider, input, projectUnit);
    },
  };
}
