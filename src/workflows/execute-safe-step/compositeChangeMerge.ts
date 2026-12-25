import type { PatchFileOperationInput } from "../../modules/patching/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { parseSymbolId } from "../../shared/symbolId.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { CompositeChangeStepInput } from "./compositeChangeTypes.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export interface StepFileFootprint {
  readonly readFiles: readonly WorkspacePath[];
  readonly writeFiles: readonly WorkspacePath[];
  readonly deletedFiles: readonly WorkspacePath[];
  readonly estimatedChangedLines: number;
  readonly summary: string;
}

export interface MergedCompositeStepsResult {
  readonly executableSteps: readonly CompositeChangeStepInput[];
  readonly mergedSameFileCount: number;
  readonly mergedFromByStepId: ReadonlyMap<string, readonly string[]>;
}

function conflict(message: string): Result<never, SafeRefactorFailureDetail> {
  return err({ code: "CHANGESET_CONFLICT", message });
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r?\n/).length;
}

function estimateOperationLines(op: PatchFileOperationInput): number {
  if (op.kind === "create") return countLines(op.content);
  if (op.kind === "delete") return 1;
  if (op.kind === "replace_full") return countLines(op.content);
  return op.hunks.reduce((sum, h) => sum + countLines(h.oldText) + countLines(h.newText), 0);
}

export function inspectStepFileFootprint(
  step: CompositeChangeStepInput,
): Result<StepFileFootprint, SafeRefactorFailureDetail> {
  const { transform } = step;
  if (transform.kind === "verifiedPatch") {
    const writeSet = new Set<WorkspacePath>();
    const readSet = new Set<WorkspacePath>();
    const deletedSet = new Set<WorkspacePath>();
    let estimated = 0;
    for (const op of transform.operations) {
      const parsed = createWorkspacePath(op.path);
      if (!parsed.ok) return conflict(`Step '${step.stepId}' has invalid path '${op.path}'.`);
      writeSet.add(parsed.value);
      if (op.kind !== "create") readSet.add(parsed.value);
      if (op.kind === "delete") deletedSet.add(parsed.value);
      estimated += estimateOperationLines(op);
    }
    return ok({
      readFiles: [...readSet].sort(compareWorkspacePaths),
      writeFiles: [...writeSet].sort(compareWorkspacePaths),
      deletedFiles: [...deletedSet].sort(compareWorkspacePaths),
      estimatedChangedLines: estimated,
      summary: `verifiedPatch (${transform.intent}, ${String(transform.operations.length)} op(s))`,
    });
  }

  const parsedSym = parseSymbolId(transform.symbolId);
  if (!parsedSym.ok) return conflict(`Step '${step.stepId}' has invalid symbolId '${transform.symbolId}'.`);
  const readSet = new Set<WorkspacePath>([parsedSym.value.file]);
  const writeSet = new Set<WorkspacePath>([parsedSym.value.file]);
  if (transform.kind === "moveSymbol") {
    const target = createWorkspacePath(transform.targetFile);
    if (!target.ok) return conflict(`Step '${step.stepId}' has invalid targetFile '${transform.targetFile}'.`);
    writeSet.add(target.value);
    return ok({
      readFiles: [...readSet].sort(compareWorkspacePaths),
      writeFiles: [...writeSet].sort(compareWorkspacePaths),
      deletedFiles: [],
      estimatedChangedLines: 20,
      summary: `moveSymbol ${parsedSym.value.name} -> ${target.value}`,
    });
  }
  if (transform.kind === "extractFunction") {
    return ok({
      readFiles: [...readSet].sort(compareWorkspacePaths),
      writeFiles: [...writeSet].sort(compareWorkspacePaths),
      deletedFiles: [],
      estimatedChangedLines: Math.max(2, transform.endLine - transform.startLine + 4),
      summary: `extractFunction ${transform.newFunctionName} from ${parsedSym.value.name} (${String(transform.startLine)}-${String(transform.endLine)})`,
    });
  }
  return ok({
    readFiles: [...readSet].sort(compareWorkspacePaths),
    writeFiles: [...writeSet].sort(compareWorkspacePaths),
    deletedFiles: [],
    estimatedChangedLines: 10,
    summary: `renameSymbol ${parsedSym.value.name} -> ${transform.newName}`,
  });
}

function tryMergeCompatibleHunkOps(
  first: PatchFileOperationInput,
  second: PatchFileOperationInput,
): PatchFileOperationInput | null {
  if (first.kind !== "edit_hunks" || second.kind !== "edit_hunks") return null;
  if (first.path !== second.path) return null;
  if (
    first.expectedBeforeFingerprint !== undefined &&
    second.expectedBeforeFingerprint !== undefined &&
    first.expectedBeforeFingerprint !== second.expectedBeforeFingerprint
  ) {
    return null;
  }
  for (const h1 of first.hunks) {
    for (const h2 of second.hunks) {
      if (h1.oldText === h2.oldText || h1.oldText.includes(h2.oldText) || h2.oldText.includes(h1.oldText)) {
        return null;
      }
    }
  }
  const expectedBeforeFingerprint =
    first.expectedBeforeFingerprint ?? second.expectedBeforeFingerprint;
  return {
    kind: "edit_hunks",
    path: first.path,
    expectedBeforeFingerprint,
    hunks: [...first.hunks, ...second.hunks],
  };
}

function tryMergeSingleOpPatchSteps(
  prevStep: CompositeChangeStepInput,
  step: CompositeChangeStepInput,
): CompositeChangeStepInput | null {
  if (prevStep.transform.kind !== "verifiedPatch" || step.transform.kind !== "verifiedPatch") return null;
  if (prevStep.transform.operations.length !== 1 || step.transform.operations.length !== 1) return null;
  const op1 = prevStep.transform.operations[0];
  const op2 = step.transform.operations[0];
  if (op1 === undefined || op2 === undefined) return null;
  const mergedOp = tryMergeCompatibleHunkOps(op1, op2);
  if (mergedOp === null) return null;
  return { ...prevStep, transform: { ...prevStep.transform, operations: [mergedOp] } };
}

export function mergeOrRejectSameFileSteps(
  ordered: readonly CompositeChangeStepInput[],
  ancestors: ReadonlyMap<string, ReadonlySet<string>>,
): Result<MergedCompositeStepsResult, SafeRefactorFailureDetail> {
  const result: CompositeChangeStepInput[] = [];
  const mergedFromByStepId = new Map<string, string[]>();
  const lastWriterByFile = new Map<WorkspacePath, number>();
  let mergedSameFileCount = 0;

  for (const step of ordered) {
    const fpRes = inspectStepFileFootprint(step);
    if (!fpRes.ok) return fpRes;
    const { writeFiles } = fpRes.value;

    let mergedIntoIdx: number | null = null;
    for (const file of writeFiles) {
      const prevIdx = lastWriterByFile.get(file);
      const prevStep = prevIdx !== undefined ? result[prevIdx] : undefined;
      if (prevIdx === undefined || prevStep === undefined) continue;
      const prevIds = mergedFromByStepId.get(prevStep.stepId) ?? [prevStep.stepId];
      if (prevIds.some((id) => ancestors.get(step.stepId)?.has(id) === true)) continue;

      const merged = tryMergeSingleOpPatchSteps(prevStep, step);
      if (merged !== null) {
        result[prevIdx] = merged;
        mergedFromByStepId.set(prevStep.stepId, [...prevIds, step.stepId]);
        mergedSameFileCount += 1;
        mergedIntoIdx = prevIdx;
        continue;
      }
      return conflict(
        `Conflicting concurrent writes to '${file}' between steps '${prevStep.stepId}' and '${step.stepId}'. Declare explicit dependsOn ordering or combine into compatible non-overlapping hunks.`,
      );
    }

    if (mergedIntoIdx === null) {
      const idx = result.length;
      result.push(step);
      for (const file of writeFiles) lastWriterByFile.set(file, idx);
    }
  }
  return ok({ executableSteps: result, mergedSameFileCount, mergedFromByStepId });
}
