import type {
  NativeTransformProviderPort,
  ProjectUnitDescriptor,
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

export async function executeNativeSubStep(params: {
  readonly provider: NativeTransformProviderPort | null;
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
  const configPath = projectUnit.configFiles[0];
  const configOpts = configPath !== undefined ? { tsconfigPath: configPath, projectConfigPath: configPath } : {};
  const planRes =
    step.transform.kind === "moveSymbol"
      ? await provider.planMoveSymbol({
          workspaceRoot: worktreeRoot,
          ...configOpts,
          symbolId: step.transform.symbolId,
          targetPath: step.transform.targetFile,
          ...(step.transform.preserveReExport !== undefined ? { preserveReExport: step.transform.preserveReExport } : {}),
          ...(step.transform.closure !== undefined ? { closure: step.transform.closure } : {}),
          ...(step.transform.allowPlainClass !== undefined ? { allowPlainClass: step.transform.allowPlainClass } : {}),
        })
      : step.transform.kind === "renameSymbol"
        ? await provider.planRenameSymbol({
            workspaceRoot: worktreeRoot,
            ...configOpts,
            symbolId: step.transform.symbolId,
            newName: step.transform.newName,
            ...(step.transform.publicExportPolicy !== undefined
              ? { publicExportPolicy: step.transform.publicExportPolicy }
              : {}),
          })
        : null;
  if (planRes === null) return err({ code: "CAPABILITY_UNSUPPORTED", message: "Unsupported transform kind." });
  if (!planRes.ok) return err({ code: planRes.error.code, message: planRes.error.message });

  const applied = await provider.applyTransformPlan({
    workspaceRoot: worktreeRoot,
    plan: planRes.value,
    ...(options?.readonlyDependencyLookupRoots !== undefined
      ? { readonlyDependencyLookupRoots: options.readonlyDependencyLookupRoots }
      : {}),
  });
  if (!applied.ok) return err({ code: applied.error.code, message: applied.error.message });

  for (const f of applied.value.appliedFiles) mutatedInComposite.add(f.path);
  return ok({
    stepId: step.stepId,
    kind: step.transform.kind,
    rawReceipt: applied.value,
    syntaxVerified: applied.value.syntaxVerified,
  });
}
