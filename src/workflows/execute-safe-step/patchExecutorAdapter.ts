import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import type { VerifiedPatchPlan, VerifiedPatchReceipt } from "../../modules/patching/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import type { VerificationPolicy } from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import { EVIDENCE_SCHEMA_VERSION } from "../evidence/index.js";
import type { EvidenceReceiptSummary, EvidenceTargetSummary } from "../evidence/index.js";
import type {
  ExecuteSafeRefactorPorts,
  PreparedChangeExecution,
  PreparedChangeStep,
} from "./ports.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
  SafeRefactorTransformRequest,
  UnknownApprovalScope,
} from "./types.js";

type VerifiedPatchRequest = Extract<
  SafeRefactorTransformRequest,
  { readonly kind: "verifiedPatch" }
>;

const LOCK_BEHAVIOR_SCOPE_LIMITATION =
  "In lock_behavior mode, newly created test files may fall outside static typecheck scope depending on project configuration.";

function buildLockBehaviorVerificationPolicy(
  basePolicy?: VerificationPolicy,
): VerificationPolicy {
  const base = basePolicy ?? DEFAULT_REFACTOR_VERIFICATION_POLICY;
  return {
    ...base,
    gates: {
      typecheck: { enabled: true, required: true },
      public_api: { enabled: true, required: true },
      architecture_fitness: { enabled: true, required: true },
      external_checks: base.gates.external_checks,
      project_tests: { enabled: true, required: true },
    },
  };
}

function matchesVerifiedPatchScope(
  plan: VerifiedPatchPlan,
  scope: UnknownApprovalScope,
): boolean {
  if (scope.operation !== "verifiedPatch") return false;
  const hasFingerprint =
    scope.planFingerprint !== undefined && scope.planFingerprint.trim().length > 0;
  const hasFiles = scope.touchedFiles !== undefined && scope.touchedFiles.length > 0;
  if (!hasFingerprint && !hasFiles) return false;
  if (hasFingerprint && scope.planFingerprint !== plan.planFingerprint) return false;
  if (hasFiles) {
    const sorted = [...new Set(scope.touchedFiles ?? [])].sort(compareWorkspacePaths);
    if (
      sorted.length !== plan.touchedFiles.length ||
      !plan.touchedFiles.every((file, index) => file === sorted[index])
    ) {
      return false;
    }
  }
  return true;
}

function projectPatchReceiptSummary(receipt: VerifiedPatchReceipt): EvidenceReceiptSummary {
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    operation: "verifiedPatch",
    planFingerprint: receipt.planFingerprint,
    appliedFiles: receipt.appliedFiles.map((entry) => ({
      file: entry.path,
      kind:
        entry.action === "create"
          ? "created"
          : entry.action === "delete"
            ? "deleted"
            : "modified",
      beforeFingerprint: entry.beforeFingerprint,
      afterFingerprint: entry.afterFingerprint,
    })),
    untouchedFilesCount: receipt.untouchedFilesCount,
    syntaxVerified: receipt.syntaxVerified,
    details: {
      mode: receipt.mode,
      intent: receipt.intent,
      totalChangedLines: receipt.totalChangedLines,
      fileCount: receipt.appliedFiles.length,
    },
  };
}

export function buildVerifiedPatchFallbackTarget(
  transform: VerifiedPatchRequest,
): EvidenceTargetSummary {
  return {
    symbolId: null,
    sourceFile: null,
    targetFile: null,
    preserveReExport: null,
    summaryLabel: `verifiedPatch (${transform.mode}/${transform.intent}, ${String(transform.operations.length)} ops)`,
  };
}

function buildPreparedPatchStep(
  plan: VerifiedPatchPlan,
  projectUnit: ProjectUnitDescriptor,
  basePolicy?: VerificationPolicy,
): PreparedChangeStep {
  const isLockBehavior = plan.mode === "lock_behavior";
  const prefix = isLockBehavior ? "test" : "refactor";
  const extraLimitations = isLockBehavior
    ? [...new Set([...plan.limitations, LOCK_BEHAVIOR_SCOPE_LIMITATION])]
    : plan.limitations;
  const tsconfigPath = plan.tsconfigPath ?? projectUnit.configFiles[0];

  const deletedFiles = plan.operations
    .filter((op) => op.kind === "delete")
    .map((op) => op.path);

  return {
    operationKind: "verifiedPatch",
    projectId: projectUnit.projectId,
    ...(tsconfigPath !== undefined ? { tsconfigPath } : {}),
    planFingerprint: plan.planFingerprint,
    affectedFiles: plan.touchedFiles,
    ...(deletedFiles.length > 0 ? { deletedFiles } : {}),
    expectedFileFingerprints: plan.expectedFileFingerprints,
    defaultCommitMessage: `${prefix}: apply verifiedPatch (${plan.intent}) across ${String(plan.touchedFiles.length)} file(s)`,
    evidenceTarget: {
      symbolId: null,
      sourceFile: plan.touchedFiles[0] ?? null,
      targetFile: null,
      preserveReExport: null,
      touchedFiles: plan.touchedFiles,
      summaryLabel: `${plan.mode}/${plan.intent} (${String(plan.touchedFiles.length)} files, ${String(plan.blastRadiusSummary.totalChangedLines)} lines)`,
    },
    matchesApprovalScope: (scope) => matchesVerifiedPatchScope(plan, scope),
    describeScope: () => `verifiedPatch ${plan.mode}/${plan.intent} (${plan.planFingerprint})`,
    rawPlan: plan,
    fitnessContext: {
      mode: plan.mode,
      patchIntent: plan.intent,
    },
    ...(isLockBehavior
      ? {
          verificationPolicyOverride: buildLockBehaviorVerificationPolicy(basePolicy),
          requireTestScript: true,
        }
      : {}),
    ...(extraLimitations.length > 0 ? { extraLimitations } : {}),
  };
}

export function prepareVerifiedPatchExecution(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
  transform: VerifiedPatchRequest,
  projectUnit: ProjectUnitDescriptor,
): Result<PreparedChangeExecution, SafeRefactorFailureDetail> {
  const syntaxSupport = ports.getSyntaxSupport?.(projectUnit.language) ?? ports.syntaxSupport;
  if (
    ports.planVerifiedPatch === undefined ||
    ports.applyVerifiedPatch === undefined ||
    syntaxSupport === undefined
  ) {
    return err({
      code: "UNEXPECTED_EXECUTION_ERROR",
      message: "Verified patch ports are not configured for this safe-step workflow.",
    });
  }
  const tsconfigPath = projectUnit.configFiles[0];
  const planResult = ports.planVerifiedPatch({
    workspaceRoot: input.targetPath,
    projectId: projectUnit.projectId,
    projectRootPath: projectUnit.rootPath,
    ...(tsconfigPath !== undefined ? { tsconfigPath } : {}),
    mode: transform.mode,
    intent: transform.intent,
    operations: transform.operations,
    syntaxSupport,
    ...(transform.policy !== undefined ? { policy: transform.policy } : {}),
  });
  if (!planResult.ok) {
    return err({ code: planResult.error.code, message: planResult.error.message });
  }

  const plan = planResult.value;
  const applyPort = ports.applyVerifiedPatch;
  const immutableOperations = transform.operations;
  return ok({
    step: buildPreparedPatchStep(plan, projectUnit, input.verificationPolicy),
    async applyInWorktree(worktreeRoot: string, options) {
      const applied = await applyPort({
        workspaceRoot: worktreeRoot,
        plan,
        operations: immutableOperations,
        syntaxSupport,
        ...(options?.approvedDeleteFingerprints !== undefined
          ? { approvedDeleteFingerprints: options.approvedDeleteFingerprints }
          : {}),
        ...(options?.requiredDeleteApprovalPaths !== undefined
          ? { requiredDeleteApprovalPaths: options.requiredDeleteApprovalPaths }
          : {}),
      });
      if (!applied.ok) {
        return err({ code: applied.error.code, message: applied.error.message });
      }
      return ok({
        rawReceipt: applied.value,
        evidenceReceipt: projectPatchReceiptSummary(applied.value),
      });
    },
  });
}
