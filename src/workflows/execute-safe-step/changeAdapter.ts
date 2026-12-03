import type {
  PublicExportRenamePolicy,
  TransformPlan,
  TransformReceipt,
} from "../../modules/refactoring/public.js";
import { DEFAULT_REFACTOR_VERIFICATION_POLICY } from "../../modules/verification/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { EVIDENCE_SCHEMA_VERSION } from "../evidence/index.js";
import type {
  EvidenceOperationKind,
  EvidenceReceiptSummary,
  EvidenceTargetSummary,
} from "../evidence/index.js";
import type { ExecuteSafeRefactorPorts } from "./ports.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorFailureDetail,
  UnknownApprovalScope,
} from "./types.js";

export type SafeRefactorPlanPayload = TransformPlan;
export type SafeRefactorReceiptPayload = TransformReceipt;

export interface PreparedChangeStep {
  readonly operationKind: EvidenceOperationKind;
  readonly tsconfigPath: WorkspacePath;
  readonly planFingerprint: string;
  readonly affectedFiles: readonly WorkspacePath[];
  readonly expectedFileFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  readonly defaultCommitMessage: string;
  readonly evidenceTarget: EvidenceTargetSummary;
  matchesApprovalScope(scope: UnknownApprovalScope): boolean;
  describeScope(): string;
  readonly rawPlan: SafeRefactorPlanPayload;
}

export interface AppliedChangeResult {
  readonly rawReceipt: SafeRefactorReceiptPayload;
  readonly evidenceReceipt: EvidenceReceiptSummary;
}

export interface ApplyInWorktreeOptions {
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface PreparedChangeExecution {
  readonly step: PreparedChangeStep;
  applyInWorktree(
    worktreeRoot: string,
    options?: ApplyInWorktreeOptions,
  ): Result<AppliedChangeResult, SafeRefactorFailureDetail>;
}

export interface RefactoringChangeAdapter {
  prepare(
    input: ExecuteSafeRefactorStepInput,
    tsconfigPath: WorkspacePath,
  ): Result<PreparedChangeExecution, SafeRefactorFailureDetail>;
  buildFallbackTarget(input: ExecuteSafeRefactorStepInput): EvidenceTargetSummary;
}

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

export function adaptTransformPlanToPreparedStep(plan: TransformPlan): PreparedChangeStep {
  const isMove = plan.operation === "moveSymbol";
  const defaultCommitMessage = isMove
    ? `refactor: move ${plan.symbolName} from ${plan.sourceFile} to ${plan.targetFile}`
    : `refactor: rename ${plan.symbolName} to ${plan.newName} in ${plan.sourceFile}`;
  const evidenceTarget: EvidenceTargetSummary = isMove
    ? { symbolId: plan.symbolId, sourceFile: plan.sourceFile, targetFile: plan.targetFile, preserveReExport: plan.preserveReExport }
    : { symbolId: plan.symbolId, sourceFile: plan.sourceFile, targetFile: null, preserveReExport: null, newName: plan.newName };
  const scopeText = isMove
    ? `${plan.operation} ${plan.symbolId} ${plan.sourceFile} -> ${plan.targetFile}`
    : `${plan.operation} ${plan.symbolId} ${plan.sourceFile} (${plan.symbolName} -> ${plan.newName})`;

  return {
    operationKind: plan.operation,
    tsconfigPath: plan.tsconfigPath,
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

export function createRefactoringChangeAdapter(
  ports: ExecuteSafeRefactorPorts,
): RefactoringChangeAdapter {
  return {
    buildFallbackTarget: buildFallbackEvidenceTarget,
    prepare(input, tsconfigPath) {
      const planResult =
        input.transform.kind === "moveSymbol"
          ? ports.planMoveSymbol({
              workspaceRoot: input.targetPath,
              tsconfigPath,
              symbolId: input.transform.symbolId,
              targetPath: input.transform.targetFile,
              ...(input.transform.preserveReExport !== undefined
                ? { preserveReExport: input.transform.preserveReExport }
                : {}),
            })
          : ports.planRenameSymbol({
              workspaceRoot: input.targetPath,
              tsconfigPath,
              symbolId: input.transform.symbolId,
              newName: input.transform.newName,
              publicExportPolicy: resolveRenamePublicExportPolicy(
                input,
                input.transform.publicExportPolicy,
              ),
              ...(input.publicApiEntryFiles !== undefined
                ? { publicApiEntryFiles: input.publicApiEntryFiles }
                : {}),
            });

      if (!planResult.ok) {
        return err({ code: planResult.error.code, message: planResult.error.message });
      }
      const plan = planResult.value;
      const step = adaptTransformPlanToPreparedStep(plan);
      return ok({
        step,
        applyInWorktree(worktreeRoot: string, options?: ApplyInWorktreeOptions) {
          const applied = ports.applyTransformPlan({
            workspaceRoot: worktreeRoot,
            plan,
            ...(options?.readonlyDependencyLookupRoots !== undefined
              ? { readonlyDependencyLookupRoots: options.readonlyDependencyLookupRoots }
              : {}),
          });
          if (!applied.ok) {
            return err({ code: applied.error.code, message: applied.error.message });
          }
          return ok({ rawReceipt: applied.value, evidenceReceipt: projectReceiptSummary(applied.value) });
        },
      });
    },
  };
}
