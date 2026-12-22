import { computeContentFingerprint } from "../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { ProjectRootPath } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import {
  resolveEffectiveBlastRadiusPolicy,
  serializePatchPlanForFingerprint,
  validatePatchPolicyAndBlastRadius,
} from "./domain/patchPolicy.js";
import type {
  PatchBlastRadiusPolicy,
  PatchBlastRadiusSummary,
  PatchFileOperation,
  PatchingError,
  PlanVerifiedPatchInput,
  VerifiedPatchOperationSummary,
  VerifiedPatchPlan,
} from "./domain/patchTypes.js";
import { computeSinglePatchOperation } from "./patchComputation.js";
import type { ComputedPatchOperation } from "./patchComputation.js";
import { resolvePatchOperationsInsideBoundary } from "./patchPathResolver.js";

export type { ComputedPatchOperation } from "./patchComputation.js";

const LOCK_BEHAVIOR_TYPECHECK_SCOPE_LIMITATION =
  "In lock_behavior mode, newly created test files may fall outside static typecheck scope depending on project configuration.";

export interface PreparedPatchComputation {
  readonly boundary: WorkspaceBoundary;
  readonly plan: VerifiedPatchPlan;
  readonly computed: readonly ComputedPatchOperation[];
}

function summarizeBlastRadius(
  computed: readonly ComputedPatchOperation[],
): PatchBlastRadiusSummary {
  let totalChangedLines = 0;
  let addedLines = 0;
  let removedLines = 0;
  let createCount = 0;
  let modifyCount = 0;
  let deleteCount = 0;
  for (const item of computed) {
    totalChangedLines += item.changedLines;
    addedLines += item.addedLines;
    removedLines += item.removedLines;
    if (item.action === "create") {
      createCount += 1;
    } else if (item.action === "modify") {
      modifyCount += 1;
    } else {
      deleteCount += 1;
    }
  }
  return {
    fileCount: computed.length,
    totalChangedLines,
    addedLines,
    removedLines,
    createCount,
    modifyCount,
    deleteCount,
  };
}

function assembleVerifiedPatchPlan(
  input: PlanVerifiedPatchInput,
  effectivePolicy: PatchBlastRadiusPolicy,
  normalizedOps: readonly PatchFileOperation[],
  sortedComputed: readonly ComputedPatchOperation[],
  blastRadiusSummary: PatchBlastRadiusSummary,
): VerifiedPatchPlan {
  const expectedFileFingerprints: Record<WorkspacePath, string | null> = {};
  const operations: VerifiedPatchOperationSummary[] = [];
  for (const item of sortedComputed) {
    expectedFileFingerprints[item.operation.path] = item.beforeFingerprint;
    operations.push({
      kind: item.operation.kind,
      path: item.operation.path,
      changedLines: item.changedLines,
      addedLines: item.addedLines,
      removedLines: item.removedLines,
      expectedBeforeFingerprint: item.beforeFingerprint,
      ...(item.operation.kind === "edit_hunks" ? { hunkCount: item.operation.hunks.length } : {}),
    });
  }

  const planFingerprint = computeContentFingerprint(
    serializePatchPlanForFingerprint({
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
      mode: input.mode,
      intent: input.intent,
      effectivePolicy,
      operations: normalizedOps,
    }),
  );

  return {
    schemaVersion: "1.0",
    operation: "verifiedPatch",
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.projectRootPath !== undefined ? { projectRootPath: input.projectRootPath } : {}),
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    mode: input.mode,
    intent: input.intent,
    effectivePolicy,
    planFingerprint,
    touchedFiles: sortedComputed.map((item) => item.operation.path),
    expectedFileFingerprints,
    blastRadiusSummary,
    operations,
    limitations: input.mode === "lock_behavior" ? [LOCK_BEHAVIOR_TYPECHECK_SCOPE_LIMITATION] : [],
  };
}

export function preparePatchComputations(
  input: PlanVerifiedPatchInput,
): Result<PreparedPatchComputation, PatchingError> {
  const boundaryResult = createWorkspaceBoundary(input.workspaceRoot);
  if (!boundaryResult.ok) {
    return err({
      code: "PATCH_PATH_OUTSIDE_WORKSPACE",
      message: `Workspace boundary error [${boundaryResult.error.code}]: ${boundaryResult.error.message}`,
    });
  }
  const policyResult = resolveEffectiveBlastRadiusPolicy(input.mode, input.policy);
  if (!policyResult.ok) {
    return policyResult;
  }

  const resolvedOps = resolvePatchOperationsInsideBoundary(boundaryResult.value, input.operations);
  if (!resolvedOps.ok) {
    return resolvedOps;
  }

  const projectRootPath: ProjectRootPath = input.projectRootPath ?? ".";
  const isTestFilePath = (filePath: WorkspacePath): boolean =>
    input.syntaxSupport.isTestFilePath(filePath, projectRootPath);

  const normalizedOps = resolvedOps.value.map((entry) => entry.op);
  const preCheck = validatePatchPolicyAndBlastRadius(
    { mode: input.mode, intent: input.intent, operations: normalizedOps, isTestFilePath },
    policyResult.value,
  );
  if (!preCheck.ok) {
    return preCheck;
  }

  const computed: ComputedPatchOperation[] = [];
  for (const entry of resolvedOps.value) {
    const item = computeSinglePatchOperation(entry.op, entry.absolutePath);
    if (!item.ok) {
      return item;
    }
    computed.push(item.value);
  }

  const blastRadiusSummary = summarizeBlastRadius(computed);
  const linesCheck = validatePatchPolicyAndBlastRadius(
    {
      mode: input.mode,
      intent: input.intent,
      operations: normalizedOps,
      isTestFilePath,
      totalChangedLines: blastRadiusSummary.totalChangedLines,
    },
    policyResult.value,
  );
  if (!linesCheck.ok) {
    return linesCheck;
  }

  const sortedComputed = [...computed].sort((left, right) =>
    compareWorkspacePaths(left.operation.path, right.operation.path),
  );
  const plan = assembleVerifiedPatchPlan(
    input,
    policyResult.value,
    normalizedOps,
    sortedComputed,
    blastRadiusSummary,
  );
  return ok({ boundary: boundaryResult.value, plan, computed: sortedComputed });
}

export function planVerifiedPatch(
  input: PlanVerifiedPatchInput,
): Result<VerifiedPatchPlan, PatchingError> {
  const prepared = preparePatchComputations(input);
  return prepared.ok ? ok(prepared.value.plan) : prepared;
}
