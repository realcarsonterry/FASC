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
import type { ReadWorkspaceFileFingerprintFn } from "./compositeChangePlan.js";
import type {
  CompositeAppliedFileRecord,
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

function buildAggregatedAppliedFiles(
  plan: CompositeChangesetPlan,
  worktreeRoot: string,
  records: readonly CompositeStepExecutionRecord[],
  readFileFingerprint: ReadWorkspaceFileFingerprintFn | undefined,
): readonly CompositeAppliedFileRecord[] {
  const touched = new Set<WorkspacePath>(plan.affectedFiles);
  const lastAfterByPath = new Map<WorkspacePath, string | null>();
  for (const rec of records) {
    for (const f of rec.rawReceipt.appliedFiles) {
      touched.add(f.path);
      lastAfterByPath.set(f.path, f.afterFingerprint);
    }
  }
  const files: CompositeAppliedFileRecord[] = [];
  for (const file of [...touched].sort()) {
    const before = plan.expectedFileFingerprints[file] ?? null;
    const diskAfter =
      readFileFingerprint !== undefined
        ? (() => {
            const fp = readFileFingerprint({ workspaceRootPath: worktreeRoot, filePath: file });
            return fp.ok ? fp.value : null;
          })()
        : (lastAfterByPath.get(file) ?? null);
    const action: "create" | "modify" | "delete" =
      before === null && diskAfter !== null
        ? "create"
        : diskAfter === null
          ? "delete"
          : "modify";
    files.push({ path: file, action, beforeFingerprint: before, afterFingerprint: diskAfter });
  }
  return files;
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

async function runCompositeStepsInWorktree(params: {
  readonly ports: ExecuteSafeRefactorPorts;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly nativeProvider: NativeTransformProviderPort | null;
  readonly plan: CompositeChangesetPlan;
  readonly executableSteps: readonly CompositeChangeStepInput[];
  readonly worktreeRoot: string;
  readonly signal?: AbortSignal;
  readonly options?: ApplyInWorktreeOptions;
}): Promise<Result<AppliedChangeResult, SafeRefactorFailureDetail>> {
  const { ports, projectUnit, nativeProvider, plan, executableSteps, worktreeRoot, signal, options } = params;
  const baselineCheck = verifyFrozenBaselineFingerprints(
    worktreeRoot,
    plan.expectedFileFingerprints,
    ports.readFileFingerprint,
  );
  if (!baselineCheck.ok) return baselineCheck;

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
  }
  if (signal?.aborted === true) {
    return err({ code: "REQUEST_CANCELLED", message: "Composite changeset cancelled after final step." });
  }
  const appliedFiles = buildAggregatedAppliedFiles(plan, worktreeRoot, records, ports.readFileFingerprint);
  const rawReceipt: CompositeChangesetReceipt = {
    schemaVersion: "1.0",
    operation: "compositeChangeset",
    planFingerprint: plan.planFingerprint,
    intent: plan.intent,
    stepReceipts: records,
    appliedFiles,
    untouchedFilesCount: records[records.length - 1]?.rawReceipt.untouchedFilesCount ?? 0,
    syntaxVerified: records.every((r) => r.syntaxVerified),
  };
  return ok({ rawReceipt, evidenceReceipt: projectCompositeReceiptSummary(rawReceipt) });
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
