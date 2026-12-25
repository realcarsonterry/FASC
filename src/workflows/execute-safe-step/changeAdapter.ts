import type {
  NativeTransformProviderPort,
  ProjectUnitDescriptor,
  PublicExportRenamePolicy,
  TransformPlan,
  TransformReceipt,
} from "../../languages/contracts/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { EVIDENCE_SCHEMA_VERSION } from "../evidence/index.js";
import type { EvidenceReceiptSummary, EvidenceTargetSummary } from "../evidence/index.js";
import {
  buildCompositeFallbackTarget,
  prepareCompositeChangesetExecution,
} from "./compositeChangeExecutor.js";
import {
  buildVerifiedPatchFallbackTarget,
  prepareVerifiedPatchExecution,
} from "./patchExecutorAdapter.js";
import type {
  ApplyInWorktreeOptions,
  ExecuteSafeRefactorPorts,
  PreparedChangeExecution,
  PreparedChangeStep,
  RefactoringChangeAdapter,
} from "./ports.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
  UnknownApprovalScope,
} from "./types.js";

export type {
  AppliedChangeResult,
  ApplyInWorktreeOptions,
  PreparedChangeExecution,
  PreparedChangeStep,
  RefactoringChangeAdapter,
} from "./ports.js";
export type { SafeRefactorPlanPayload, SafeRefactorReceiptPayload } from "./types.js";

function resolveRenamePublicExportPolicy(
  input: ExecuteSafeRefactorStepInput,
  requested: PublicExportRenamePolicy | undefined,
): PublicExportRenamePolicy {
  const policy = input.verificationPolicy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY;
  const gateActive = policy.gates.public_api.enabled && policy.gates.public_api.required;
  return gateActive ? (requested ?? "defer_to_gate") : "block";
}

function buildExpectedFingerprints(
  plan: TransformPlan,
): Readonly<Record<WorkspacePath, string | null>> {
  const map: Record<WorkspacePath, string | null> = { ...plan.expectedFileFingerprints };
  if (!Object.prototype.hasOwnProperty.call(map, plan.sourceFile)) {
    map[plan.sourceFile] = plan.sourceFingerprint;
  }
  return map;
}

function matchesPlanScope(plan: TransformPlan, scope: UnknownApprovalScope): boolean {
  if (scope.operation === "verifiedPatch" || scope.operation === "delete") return false;
  if (
    scope.operation !== plan.operation ||
    scope.symbolId !== plan.symbolId ||
    scope.sourceFile !== plan.sourceFile
  ) {
    return false;
  }
  return plan.operation === "moveSymbol" && scope.operation === "moveSymbol"
    ? scope.targetFile === plan.targetFile
    : plan.operation === "renameSymbol" && scope.operation === "renameSymbol"
      ? scope.newName === plan.newName
      : false;
}

function projectReceiptSummary(receipt: TransformReceipt): EvidenceReceiptSummary {
  const appliedFiles = receipt.appliedFiles.map((entry) => ({
    file: entry.path,
    kind: entry.action === "create" ? ("created" as const) : ("modified" as const),
    beforeFingerprint: entry.beforeFingerprint,
    afterFingerprint: entry.afterFingerprint,
  }));
  const details =
    receipt.operation === "moveSymbol"
      ? {
          symbolId: receipt.symbolId,
          sourceFile: receipt.sourceFile,
          targetFile: receipt.targetFile,
          preserveReExport: receipt.preserveReExport,
        }
      : {
          symbolId: receipt.symbolId,
          newSymbolId: receipt.newSymbolId,
          oldName: receipt.oldName,
          newName: receipt.newName,
          sourceFile: receipt.sourceFile,
          editCount: receipt.editCount,
          affectsPublicApi: receipt.affectsPublicApi,
        };
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    operation: receipt.operation,
    planFingerprint: receipt.planFingerprint,
    appliedFiles,
    untouchedFilesCount: receipt.untouchedFilesCount,
    syntaxVerified: receipt.syntaxVerified,
    details,
  };
}

export function adaptTransformPlanToPreparedStep(
  plan: TransformPlan,
  projectUnit?: ProjectUnitDescriptor,
): PreparedChangeStep {
  const isMove = plan.operation === "moveSymbol";
  const defaultCommitMessage = isMove
    ? `refactor: move ${plan.symbolName} from ${plan.sourceFile} to ${plan.targetFile}`
    : `refactor: rename ${plan.symbolName} to ${plan.newName} in ${plan.sourceFile}`;
  const evidenceTarget: EvidenceTargetSummary = isMove
    ? {
        symbolId: plan.symbolId,
        sourceFile: plan.sourceFile,
        targetFile: plan.targetFile,
        preserveReExport: plan.preserveReExport,
      }
    : {
        symbolId: plan.symbolId,
        sourceFile: plan.sourceFile,
        targetFile: null,
        preserveReExport: null,
        newName: plan.newName,
      };
  const scopeText = isMove
    ? `${plan.operation} ${plan.symbolId} ${plan.sourceFile} -> ${plan.targetFile}`
    : `${plan.operation} ${plan.symbolId} ${plan.sourceFile} (${plan.symbolName} -> ${plan.newName})`;

  return {
    operationKind: plan.operation,
    ...(projectUnit !== undefined ? { projectId: projectUnit.projectId } : {}),
    tsconfigPath: plan.tsconfigPath,
    ...(plan.projectConfigPath !== undefined ? { projectConfigPath: plan.projectConfigPath } : {}),
    planFingerprint: plan.planFingerprint,
    affectedFiles: plan.fileChanges.map((change) => change.file),
    expectedFileFingerprints: buildExpectedFingerprints(plan),
    defaultCommitMessage,
    evidenceTarget,
    matchesApprovalScope: (scope) => matchesPlanScope(plan, scope),
    describeScope: () => scopeText,
    rawPlan: plan,
  };
}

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

async function prepareNativeTransform(
  provider: NativeTransformProviderPort,
  input: ExecuteSafeRefactorStepInput,
  projectUnit: ProjectUnitDescriptor,
): Promise<Result<PreparedChangeExecution, SafeRefactorFailureDetail>> {
  const configPath = projectUnit.configFiles[0];
  const configOptions =
    configPath !== undefined
      ? { tsconfigPath: configPath, projectConfigPath: configPath }
      : {};
  const planResult =
    input.transform.kind === "moveSymbol"
      ? await provider.planMoveSymbol({
          workspaceRoot: input.targetPath,
          ...configOptions,
          symbolId: input.transform.symbolId,
          targetPath: input.transform.targetFile,
          ...(input.transform.preserveReExport !== undefined
            ? { preserveReExport: input.transform.preserveReExport }
            : {}),
          ...(input.transform.closure !== undefined ? { closure: input.transform.closure } : {}),
          ...(input.transform.allowPlainClass !== undefined
            ? { allowPlainClass: input.transform.allowPlainClass }
            : {}),
        })
      : input.transform.kind === "renameSymbol"
        ? await provider.planRenameSymbol({
            workspaceRoot: input.targetPath,
            ...configOptions,
            symbolId: input.transform.symbolId,
            newName: input.transform.newName,
            publicExportPolicy: resolveRenamePublicExportPolicy(
              input,
              input.transform.publicExportPolicy,
            ),
            ...(input.publicApiEntryFiles !== undefined
              ? { publicApiEntryFiles: input.publicApiEntryFiles }
              : {}),
            ...(input.publicApiScope !== undefined
              ? { publicApiScope: input.publicApiScope }
              : {}),
          })
        : null;

  if (planResult === null) {
    return err({ code: "CAPABILITY_UNSUPPORTED", message: "Unsupported transform kind." });
  }
  if (!planResult.ok) {
    return err({ code: planResult.error.code, message: planResult.error.message });
  }
  const plan = planResult.value;
  return ok({
    step: adaptTransformPlanToPreparedStep(plan, projectUnit),
    async applyInWorktree(worktreeRoot: string, options?: ApplyInWorktreeOptions) {
      const applied = await provider.applyTransformPlan({
        workspaceRoot: worktreeRoot,
        plan,
        ...(options?.readonlyDependencyLookupRoots !== undefined
          ? { readonlyDependencyLookupRoots: options.readonlyDependencyLookupRoots }
          : {}),
      });
      if (!applied.ok) {
        return err({ code: applied.error.code, message: applied.error.message });
      }
      return ok({
        rawReceipt: applied.value,
        evidenceReceipt: projectReceiptSummary(applied.value),
      });
    },
  });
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
      return prepareNativeTransform(provider, input, projectUnit);
    },
  };
}
