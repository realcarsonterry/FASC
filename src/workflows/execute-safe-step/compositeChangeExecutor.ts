import type {
  NativeTransformProviderPort,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { EVIDENCE_SCHEMA_VERSION } from "../evidence/index.js";
import type { EvidenceReceiptSummary, EvidenceTargetSummary } from "../evidence/index.js";
import { planCompositeChangeset } from "./compositeChangePlan.js";
import { isPathInsideProjectRoot } from "../../shared/languageId.js";
import type { ChangeMeter } from "../../modules/patching/public.js";
import type {
  CompositeChangeStepInput,
  CompositeChangesetPlan,
  CompositeChangesetReceipt,
  CompositeChangesetRequest,
  CompositeStepExecutionRecord,
} from "./compositeChangeTypes.js";
import {
  executeNativeSubStep,
  executeVerifiedPatchSubStep,
  verifyFrozenBaselineFingerprints,
} from "./compositeSubStepRunner.js";
import type {
  AppliedChangeResult,
  ApplyInWorktreeOptions,
  ExecuteSafeRefactorPorts,
  PreparedChangeExecution,
  PreparedChangeStep,
} from "./ports.js";
import type { ExecuteSafeRefactorStepInput, SafeRefactorFailureDetail } from "./types.js";

export function buildCompositeFallbackTarget(
  transform: CompositeChangesetRequest,
): EvidenceTargetSummary {
  return {
    symbolId: transform.structuralGoal?.target ?? null,
    sourceFile: null,
    targetFile: null,
    preserveReExport: null,
    summaryLabel: `compositeChangeset (${transform.intent}, ${String(transform.steps.length)} steps)`,
  };
}

function captureNativeFiles(
  params: CompositeRun,
  meter: ChangeMeter,
  files: readonly WorkspacePath[],
): Result<void, SafeRefactorFailureDetail> {
  for (const file of files) {
    if (params.plan.affectedFiles.includes(file)) continue;
    if (params.approvalBound || params.options?.blockingFiles?.has(file) ||
        !isPathInsideProjectRoot(file, params.projectUnit.rootPath)) {
      return err({code:"CHANGESET_SCOPE_EXPANDED", message:`Unapproved composite consumer '${file}'.`});
    }
  }
  return meter.capture(files);
}

function projectCompositeReceiptSummary(receipt: CompositeChangesetReceipt): EvidenceReceiptSummary {
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    operation: "compositeChangeset",
    planFingerprint: receipt.planFingerprint,
    appliedFiles: receipt.appliedFiles.map((f) => ({
      file: f.path,
      kind: f.action === "create" ? "created" : f.action === "delete" ? "deleted" : "modified",
      beforeFingerprint: f.beforeFingerprint,
      afterFingerprint: f.afterFingerprint,
    })),
    untouchedFilesCount: receipt.untouchedFilesCount,
    syntaxVerified: receipt.syntaxVerified,
    details: {
      intent: receipt.intent,
      totalChangedLines: receipt.totalChangedLines,
      stepCount: receipt.stepReceipts.length,
      stepIds: receipt.stepReceipts.map((s) => s.stepId).join(","),
    },
  };
}

export function buildPreparedCompositeStep(
  plan: CompositeChangesetPlan,
  projectUnit: ProjectUnitDescriptor,
  revision: string | undefined,
): PreparedChangeStep {
  return {
    operationKind: "compositeChangeset",
    projectId: projectUnit.projectId,
    ...(plan.tsconfigPath !== undefined ? { tsconfigPath: plan.tsconfigPath } : {}),
    planFingerprint: plan.planFingerprint,
    affectedFiles: plan.affectedFiles,
    ...(plan.deletedFiles.length > 0 ? { deletedFiles: plan.deletedFiles } : {}),
    expectedFileFingerprints: plan.expectedFileFingerprints,
    defaultCommitMessage: `refactor: apply compositeChangeset (${plan.intent}, ${String(plan.steps.length)} steps) across ${String(plan.affectedFiles.length)} file(s)`,
    evidenceTarget: {
      symbolId: plan.structuralGoal?.target ?? null,
      sourceFile: plan.affectedFiles[0] ?? null,
      targetFile: null,
      preserveReExport: null,
      touchedFiles: plan.affectedFiles,
      summaryLabel: `compositeChangeset (${plan.intent}, ${String(plan.steps.length)} steps, ${String(plan.affectedFiles.length)} files)`,
    },
    matchesApprovalScope: (scope) =>
      scope.operation === "compositeChangeset" && scope.projectId === plan.projectId &&
      scope.revision === revision && scope.planFingerprint === plan.planFingerprint,
    describeScope: () => `compositeChangeset (${plan.intent}) ${plan.orderedStepIds.join(" -> ")}`,
    rawPlan: plan,
    fitnessContext: {
      mode: "refactor",
      patchIntent: plan.intent,
      ...(plan.structuralGoal !== undefined ? { structuralGoal: plan.structuralGoal } : {}),
    },
    extraLimitations: plan.limitations,
  };
}

interface CompositeRun {
  readonly approvalBound: boolean;
  readonly ports: ExecuteSafeRefactorPorts;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly nativeProvider: NativeTransformProviderPort | null;
  readonly plan: CompositeChangesetPlan;
  readonly executableSteps: readonly CompositeChangeStepInput[];
  readonly worktreeRoot: string;
  readonly signal?: AbortSignal;
  readonly options?: ApplyInWorktreeOptions;
}

async function runCompositeStepsInWorktree(params: CompositeRun): Promise<Result<AppliedChangeResult, SafeRefactorFailureDetail>> {
  const { ports, projectUnit, nativeProvider, plan, executableSteps, worktreeRoot, signal, options } = params;
  const baselineCheck = verifyFrozenBaselineFingerprints(
    worktreeRoot,
    plan.expectedFileFingerprints,
    ports.readFileFingerprint,
  );
  if (!baselineCheck.ok) return baselineCheck;

  const meter = ports.createChangeMeter?.(worktreeRoot, plan.maxTotalFiles, plan.maxTotalChangedLines);
  if (!meter) return err({code:"CHANGESET_DIFF_UNAVAILABLE", message:"No composite metering port."});
  const initial = meter.capture(plan.affectedFiles);
  if (!initial.ok) return initial;
  const records: CompositeStepExecutionRecord[] = [];
  const mutatedInComposite = new Set<WorkspacePath>();
  for (const subStep of executableSteps) {
    if (signal?.aborted === true) {
      return err({ code: "REQUEST_CANCELLED", message: `Composite changeset cancelled before step '${subStep.stepId}'.` });
    }
    const execRes =
      subStep.transform.kind === "verifiedPatch"
        ? await executeVerifiedPatchSubStep({
            ports,
            projectUnit,
            step: subStep,
            worktreeRoot,
            mutatedInComposite,
            baselineFingerprints: plan.expectedFileFingerprints,
            ...(options !== undefined ? { options } : {}),
          })
        : await executeNativeSubStep({
            provider: nativeProvider,
            capture: files => captureNativeFiles(params, meter, files),
            projectUnit,
            step: subStep,
            worktreeRoot,
            mutatedInComposite,
            ...(options !== undefined ? { options } : {}),
          });
    if (!execRes.ok) {
      return err({ code: execRes.error.code, message: `Composite step '${subStep.stepId}' failed: ${execRes.error.message}` });
    }
    records.push(execRes.value);
    const measured = meter.measure();
    if (!measured.ok) return measured;
  }
  if (signal?.aborted === true) {
    return err({ code: "REQUEST_CANCELLED", message: "Composite changeset cancelled after final step." });
  }
  return finishComposite(plan, records, meter);
}

function finishComposite(
  plan: CompositeChangesetPlan, records: CompositeStepExecutionRecord[], meter: ChangeMeter,
): Result<AppliedChangeResult, SafeRefactorFailureDetail> {
  const measured = meter.measure();
  if (!measured.ok) return measured;
  const appliedFiles = measured.value;
  const rawReceipt: CompositeChangesetReceipt = {
    schemaVersion: "1.0",
    operation: "compositeChangeset",
    planFingerprint: plan.planFingerprint,
    intent: plan.intent,
    totalChangedLines: appliedFiles.reduce((n, item) => n + item.changedLines, 0),
    stepReceipts: records,
    appliedFiles,
    untouchedFilesCount: records[records.length - 1]?.rawReceipt.untouchedFilesCount ?? 0,
    syntaxVerified: records.every((r) => r.syntaxVerified),
  };
  return ok({
    rawReceipt, evidenceReceipt: projectCompositeReceiptSummary(rawReceipt),
    recheckBudget() {
      const final = meter.measure();
      if (!final.ok) return final;
      return JSON.stringify(final.value) === JSON.stringify(appliedFiles)
        ? ok(undefined)
        : err({code:"CANDIDATE_DRIFT", message:"Composite files changed during verification."});
    },
  });
}

export function prepareCompositeChangesetExecution(
  ports: ExecuteSafeRefactorPorts,
  input: ExecuteSafeRefactorStepInput,
  request: CompositeChangesetRequest,
  projectUnit: ProjectUnitDescriptor,
  nativeProvider: NativeTransformProviderPort | null,
): Result<PreparedChangeExecution, SafeRefactorFailureDetail> {
  const syntaxSupport = ports.getSyntaxSupport?.(projectUnit.language) ?? ports.syntaxSupport;
  const isTestFilePath =
    syntaxSupport !== undefined
      ? (filePath: WorkspacePath) => syntaxSupport.isTestFilePath(filePath, projectUnit.rootPath)
      : undefined;
  const planned = planCompositeChangeset({
    workspaceRoot: input.targetPath,
    projectUnit,
    request,
    ...(ports.readFileFingerprint !== undefined ? { readFileFingerprint: ports.readFileFingerprint } : {}),
    ...(isTestFilePath !== undefined ? { isTestFilePath } : {}),
  });
  if (!planned.ok) return planned;
  const { plan, executableSteps } = planned.value;
  return ok({
    step: buildPreparedCompositeStep(plan, projectUnit, input.expectedRevision),
    applyInWorktree: (worktreeRoot, options) =>
      runCompositeStepsInWorktree({
        approvalBound: (input.approvals?.length ?? 0) > 0,
        ports,
        projectUnit,
        nativeProvider,
        plan,
        executableSteps,
        worktreeRoot,
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
        ...(options !== undefined ? { options } : {}),
      }),
  });
}
