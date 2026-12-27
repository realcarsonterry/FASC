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
import type {
  ApplyInWorktreeOptions,
  PreparedChangeExecution,
  PreparedChangeStep,
} from "./ports.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
  UnknownApprovalScope,
} from "./types.js";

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
  if (scope.operation === "verifiedPatch" || scope.operation === "delete" || scope.operation === "compositeChangeset") return false;
  if (
    scope.operation !== plan.operation ||
    scope.symbolId !== plan.symbolId ||
    scope.sourceFile !== plan.sourceFile
  ) {
    return false;
  }
  if (plan.operation === "moveSymbol" && scope.operation === "moveSymbol") {
    return scope.targetFile === plan.targetFile;
  }
  if (plan.operation === "renameSymbol" && scope.operation === "renameSymbol") {
    return scope.newName === plan.newName;
  }
  if (plan.operation === "extractFunction" && scope.operation === "extractFunction") {
    return scope.newFunctionName === plan.newFunctionName;
  }
  return false;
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
      : receipt.operation === "extractFunction"
        ? {
            symbolId: receipt.symbolId,
            extractedSymbolId: receipt.extractedSymbolId,
            newFunctionName: receipt.newFunctionName,
            sourceFile: receipt.sourceFile,
            startLine: receipt.startLine,
            endLine: receipt.endLine,
            parameterCount: receipt.parameterCount,
            returnKind: receipt.returnKind,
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

function describeTransformPlanMetadata(plan: TransformPlan): {
  readonly defaultCommitMessage: string;
  readonly evidenceTarget: EvidenceTargetSummary;
  readonly scopeText: string;
} {
  if (plan.operation === "moveSymbol") {
    return {
      defaultCommitMessage: `refactor: move ${plan.symbolName} from ${plan.sourceFile} to ${plan.targetFile}`,
      evidenceTarget: {
        symbolId: plan.symbolId,
        sourceFile: plan.sourceFile,
        targetFile: plan.targetFile,
        preserveReExport: plan.preserveReExport,
      },
      scopeText: `${plan.operation} ${plan.symbolId} ${plan.sourceFile} -> ${plan.targetFile}`,
    };
  }
  if (plan.operation === "extractFunction") {
    return {
      defaultCommitMessage: `refactor: extract ${plan.newFunctionName} from ${plan.containerName} in ${plan.sourceFile}`,
      evidenceTarget: {
        symbolId: plan.symbolId,
        sourceFile: plan.sourceFile,
        targetFile: null,
        preserveReExport: null,
        newName: plan.newFunctionName,
        summaryLabel: `extractFunction ${plan.newFunctionName} from ${plan.containerName} (${plan.sourceFile}:${String(plan.startLine)}-${String(plan.endLine)})`,
      },
      scopeText: `${plan.operation} ${plan.symbolId} ${plan.sourceFile}:${String(plan.startLine)}-${String(plan.endLine)} -> ${plan.newFunctionName}`,
    };
  }
  return {
    defaultCommitMessage: `refactor: rename ${plan.symbolName} to ${plan.newName} in ${plan.sourceFile}`,
    evidenceTarget: {
      symbolId: plan.symbolId,
      sourceFile: plan.sourceFile,
      targetFile: null,
      preserveReExport: null,
      newName: plan.newName,
    },
    scopeText: `${plan.operation} ${plan.symbolId} ${plan.sourceFile} (${plan.symbolName} -> ${plan.newName})`,
  };
}

export function adaptTransformPlanToPreparedStep(
  plan: TransformPlan,
  projectUnit?: ProjectUnitDescriptor,
): PreparedChangeStep {
  const { defaultCommitMessage, evidenceTarget, scopeText } = describeTransformPlanMetadata(plan);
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

async function planNativeTransformRequest(
  provider: NativeTransformProviderPort,
  input: ExecuteSafeRefactorStepInput,
  projectUnit: ProjectUnitDescriptor,
): Promise<Result<TransformPlan, SafeRefactorFailureDetail>> {
  const configPath = projectUnit.configFiles[0];
  const configOptions =
    configPath !== undefined ? { tsconfigPath: configPath, projectConfigPath: configPath } : {};

  if (input.transform.kind === "moveSymbol") {
    const res = await provider.planMoveSymbol({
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
    });
    return res.ok ? res : err({ code: res.error.code, message: res.error.message });
  }

  if (input.transform.kind === "renameSymbol") {
    const res = await provider.planRenameSymbol({
      workspaceRoot: input.targetPath,
      ...configOptions,
      symbolId: input.transform.symbolId,
      newName: input.transform.newName,
      publicExportPolicy: resolveRenamePublicExportPolicy(input, input.transform.publicExportPolicy),
      ...(input.publicApiEntryFiles !== undefined
        ? { publicApiEntryFiles: input.publicApiEntryFiles }
        : {}),
      ...(input.publicApiScope !== undefined ? { publicApiScope: input.publicApiScope } : {}),
    });
    return res.ok ? res : err({ code: res.error.code, message: res.error.message });
  }

  if (input.transform.kind === "extractFunction") {
    if (provider.planExtractFunction === undefined) {
      return err({
        code: "CAPABILITY_UNSUPPORTED",
        message: `Language '${projectUnit.language}' does not support native 'extractFunction'.`,
      });
    }
    const res = await provider.planExtractFunction({
      workspaceRoot: input.targetPath,
      ...configOptions,
      symbolId: input.transform.symbolId,
      ...(input.transform.methodName !== undefined ? { methodName: input.transform.methodName } : {}),
      newFunctionName: input.transform.newFunctionName,
      startLine: input.transform.startLine,
      endLine: input.transform.endLine,
    });
    return res.ok ? res : err({ code: res.error.code, message: res.error.message });
  }

  return err({ code: "CAPABILITY_UNSUPPORTED", message: "Unsupported transform kind." });
}

export async function prepareNativeTransformExecution(
  provider: NativeTransformProviderPort,
  input: ExecuteSafeRefactorStepInput,
  projectUnit: ProjectUnitDescriptor,
): Promise<Result<PreparedChangeExecution, SafeRefactorFailureDetail>> {
  const planResult = await planNativeTransformRequest(provider, input, projectUnit);
  if (!planResult.ok) return planResult;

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
