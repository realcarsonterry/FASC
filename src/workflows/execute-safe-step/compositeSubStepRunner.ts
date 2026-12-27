import type {
  NativeTransformProviderPort,
  ProjectUnitDescriptor,
  TransformPlan,
} from "../../languages/contracts/public.js";
import type { PatchFileOperationInput } from "../../modules/patching/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ReadWorkspaceFileFingerprintFn } from "./compositeChangePlan.js";
import type {
  CompositeChangeStepInput,
  CompositeStepExecutionRecord,
} from "./compositeChangeTypes.js";
import type { ApplyInWorktreeOptions, ExecuteSafeRefactorPorts } from "./ports.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export function verifyFrozenBaselineFingerprints(
  worktreeRoot: string,
  expectedFileFingerprints: Readonly<Record<WorkspacePath, string | null>>,
  readFileFingerprint: ReadWorkspaceFileFingerprintFn | undefined,
): Result<void, SafeRefactorFailureDetail> {
  if (readFileFingerprint === undefined) return ok(undefined);
  for (const [rawFile, expectedFp] of Object.entries(expectedFileFingerprints)) {
    const filePath = rawFile as WorkspacePath;
    const current = readFileFingerprint({ workspaceRootPath: worktreeRoot, filePath });
    if (!current.ok) {
      return err({ code: "WORKSPACE_INVALID", message: current.error.message });
    }
    if (current.value !== expectedFp) {
      return err({
        code: "STALE_PLAN_FINGERPRINT",
        message: `Frozen baseline fingerprint mismatch for '${filePath}' before composite execution.`,
      });
    }
  }
  return ok(undefined);
}

function refreshPatchOperationFingerprints(params: {
  readonly worktreeRoot: string;
  readonly operations: readonly PatchFileOperationInput[];
  readonly mutatedInComposite: ReadonlySet<WorkspacePath>;
  readonly baselineFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  readonly readFileFingerprint: ReadWorkspaceFileFingerprintFn | undefined;
}): Result<readonly PatchFileOperationInput[], SafeRefactorFailureDetail> {
  const { worktreeRoot, operations, mutatedInComposite, baselineFingerprints, readFileFingerprint } = params;
  const refreshed: PatchFileOperationInput[] = [];
  for (const op of operations) {
    const parsed = createWorkspacePath(op.path);
    if (!parsed.ok) {
      return err({ code: "CHANGESET_CONFLICT", message: `Invalid patch path '${op.path}'.` });
    }
    if (op.kind === "create" || !mutatedInComposite.has(parsed.value) || readFileFingerprint === undefined) {
      refreshed.push(op);
      continue;
    }
    const currentFp = readFileFingerprint({
      workspaceRootPath: worktreeRoot,
      filePath: parsed.value,
    });
    if (!currentFp.ok || currentFp.value === null) {
      return err({
        code: "STALE_PLAN_FINGERPRINT",
        message: `Expected intermediate file '${parsed.value}' missing during composite step execution.`,
      });
    }
    const baselineFp = baselineFingerprints[parsed.value] ?? null;
    if (
      op.expectedBeforeFingerprint !== undefined &&
      baselineFp !== null &&
      op.expectedBeforeFingerprint !== baselineFp &&
      op.expectedBeforeFingerprint !== currentFp.value
    ) {
      return err({
        code: "STALE_PLAN_FINGERPRINT",
        message: `Caller expectedBeforeFingerprint for '${parsed.value}' does not match frozen baseline or current worktree state.`,
      });
    }
    refreshed.push({ ...op, expectedBeforeFingerprint: currentFp.value });
  }
  return ok(refreshed);
}

function buildDeleteApprovalOptions(options?: ApplyInWorktreeOptions) {
  return {
    ...(options?.approvedDeleteFingerprints !== undefined
      ? { approvedDeleteFingerprints: options.approvedDeleteFingerprints }
      : {}),
    ...(options?.requiredDeleteApprovalPaths !== undefined
      ? { requiredDeleteApprovalPaths: options.requiredDeleteApprovalPaths }
      : {}),
  };
}

export async function executeVerifiedPatchSubStep(params: {
  readonly ports: ExecuteSafeRefactorPorts;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly step: CompositeChangeStepInput;
  readonly worktreeRoot: string;
  readonly mutatedInComposite: Set<WorkspacePath>;
  readonly baselineFingerprints: Readonly<Record<WorkspacePath, string | null>>;
  readonly options?: ApplyInWorktreeOptions;
}): Promise<Result<CompositeStepExecutionRecord, SafeRefactorFailureDetail>> {
  const { ports, projectUnit, step, worktreeRoot, mutatedInComposite, baselineFingerprints, options } = params;
  if (step.transform.kind !== "verifiedPatch") {
    return err({ code: "CAPABILITY_UNSUPPORTED", message: "Unexpected step kind." });
  }
  const syntaxSupport = ports.getSyntaxSupport?.(projectUnit.language) ?? ports.syntaxSupport;
  if (!ports.planVerifiedPatch || !ports.applyVerifiedPatch || !syntaxSupport) {
    return err({ code: "CAPABILITY_UNSUPPORTED", message: "Verified patch or syntax support is not configured." });
  }
  const refreshedOps = refreshPatchOperationFingerprints({
    worktreeRoot,
    operations: step.transform.operations,
    mutatedInComposite,
    baselineFingerprints,
    readFileFingerprint: ports.readFileFingerprint,
  });
  if (!refreshedOps.ok) return refreshedOps;

  const tsconfigPath = projectUnit.configFiles[0];
  const planRes = ports.planVerifiedPatch({
    workspaceRoot: worktreeRoot,
    projectId: projectUnit.projectId,
    projectRootPath: projectUnit.rootPath,
    mode: step.transform.mode,
    intent: step.transform.intent,
    operations: refreshedOps.value,
    syntaxSupport,
    ...(tsconfigPath !== undefined ? { tsconfigPath } : {}),
    ...(step.transform.policy !== undefined ? { policy: step.transform.policy } : {}),
  });
  if (!planRes.ok) return err({ code: planRes.error.code, message: planRes.error.message });

  const applied = await ports.applyVerifiedPatch({
    workspaceRoot: worktreeRoot,
    plan: planRes.value,
    operations: refreshedOps.value,
    syntaxSupport,
    ...buildDeleteApprovalOptions(options),
  });
  if (!applied.ok) return err({ code: applied.error.code, message: applied.error.message });

  for (const f of applied.value.appliedFiles) mutatedInComposite.add(f.path);
  return ok({
    stepId: step.stepId,
    kind: "verifiedPatch",
    rawReceipt: applied.value,
    syntaxVerified: applied.value.syntaxVerified,
  });
}

async function planNativeSubStep(
  provider: NativeTransformProviderPort,
  projectUnit: ProjectUnitDescriptor,
  step: CompositeChangeStepInput,
  worktreeRoot: string,
): Promise<Result<TransformPlan, SafeRefactorFailureDetail>> {
  const configPath = projectUnit.configFiles[0];
  const configOpts = configPath !== undefined ? { tsconfigPath: configPath, projectConfigPath: configPath } : {};
  const { transform } = step;

  if (transform.kind === "moveSymbol") {
    const res = await provider.planMoveSymbol({
      workspaceRoot: worktreeRoot,
      ...configOpts,
      symbolId: transform.symbolId,
      targetPath: transform.targetFile,
      ...(transform.preserveReExport !== undefined ? { preserveReExport: transform.preserveReExport } : {}),
      ...(transform.closure !== undefined ? { closure: transform.closure } : {}),
      ...(transform.allowPlainClass !== undefined ? { allowPlainClass: transform.allowPlainClass } : {}),
    });
    return res.ok ? res : err({ code: res.error.code, message: res.error.message });
  }

  if (transform.kind === "renameSymbol") {
    const res = await provider.planRenameSymbol({
      workspaceRoot: worktreeRoot,
      ...configOpts,
      symbolId: transform.symbolId,
      newName: transform.newName,
      ...(transform.publicExportPolicy !== undefined ? { publicExportPolicy: transform.publicExportPolicy } : {}),
    });
    return res.ok ? res : err({ code: res.error.code, message: res.error.message });
  }

  if (transform.kind === "extractFunction") {
    if (provider.planExtractFunction === undefined) {
      return err({
        code: "CAPABILITY_UNSUPPORTED",
        message: `Language '${projectUnit.language}' does not support native 'extractFunction'.`,
      });
    }
    const res = await provider.planExtractFunction({
      workspaceRoot: worktreeRoot,
      ...configOpts,
      symbolId: transform.symbolId,
      ...(transform.methodName !== undefined ? { methodName: transform.methodName } : {}),
      newFunctionName: transform.newFunctionName,
      startLine: transform.startLine,
      endLine: transform.endLine,
    });
    return res.ok ? res : err({ code: res.error.code, message: res.error.message });
  }

  return err({ code: "CAPABILITY_UNSUPPORTED", message: "Unsupported transform kind." });
}

export async function executeNativeSubStep(params: {
  readonly provider: NativeTransformProviderPort | null;
  readonly capture: (files: readonly WorkspacePath[]) => Result<void, SafeRefactorFailureDetail>;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly step: CompositeChangeStepInput;
  readonly worktreeRoot: string;
  readonly mutatedInComposite: Set<WorkspacePath>;
  readonly options?: ApplyInWorktreeOptions;
}): Promise<Result<CompositeStepExecutionRecord, SafeRefactorFailureDetail>> {
  const { provider, projectUnit, step, worktreeRoot, mutatedInComposite, options } = params;
  if (provider === null) {
    return err({
      code: "CAPABILITY_UNSUPPORTED",
      message: `Language '${projectUnit.language}' does not support native '${step.transform.kind}'.`,
    });
  }
  const planRes = await planNativeSubStep(provider, projectUnit, step, worktreeRoot);
  if (!planRes.ok) return planRes;

  const captured = params.capture(planRes.value.fileChanges.map((item) => item.file));
  if (!captured.ok) return captured;
  const applied = await provider.applyTransformPlan({
    workspaceRoot: worktreeRoot,
    plan: planRes.value,
    ...(options?.readonlyDependencyLookupRoots !== undefined
      ? { readonlyDependencyLookupRoots: options.readonlyDependencyLookupRoots }
      : {}),
  });
  if (!applied.ok) return err({ code: applied.error.code, message: applied.error.message });

  const declared = new Set(planRes.value.fileChanges.map((change) => change.file));
  for (const f of applied.value.appliedFiles) {
    if (!declared.has(f.path)) {
      return err({code:"CHANGESET_SCOPE_EXPANDED", message:`Native change to unplanned file '${f.path}'.`});
    }
    mutatedInComposite.add(f.path);
  }
  return ok({
    stepId: step.stepId,
    kind: step.transform.kind,
    rawReceipt: applied.value,
    syntaxVerified: applied.value.syntaxVerified,
  });
}
