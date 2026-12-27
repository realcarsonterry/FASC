import crypto from "node:crypto";
import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { inspectStepFileFootprint, mergeOrRejectSameFileSteps } from "./compositeChangeMerge.js";
import type {
  CompositeChangeStepInput,
  CompositeChangesetPlan,
  CompositeChangesetRequest,
  CompositeStepPlanEntry,
} from "./compositeChangeTypes.js";
import type { SafeRefactorFailureDetail } from "./types.js";

export type ReadWorkspaceFileFingerprintFn = (input: {
  readonly workspaceRootPath: string;
  readonly filePath: WorkspacePath;
}) => Result<string | null, { readonly code: string; readonly message: string }>;

export const DEFAULT_COMPOSITE_MAX_STEPS = 20;
export const DEFAULT_COMPOSITE_MAX_FILES = 20;
export const ABSOLUTE_COMPOSITE_MAX_FILES = 50;
export const DEFAULT_COMPOSITE_MAX_CHANGED_LINES = 600;
export const ABSOLUTE_COMPOSITE_MAX_CHANGED_LINES = 2000;

export interface ResolvedCompositePlan {
  readonly plan: CompositeChangesetPlan;
  readonly executableSteps: readonly CompositeChangeStepInput[];
}

function conflict(message: string): Result<never, SafeRefactorFailureDetail> {
  return err({ code: "CHANGESET_CONFLICT", message });
}

function checkTestMixingGuard(
  step: CompositeChangeStepInput,
  isTestFilePath?: (filePath: WorkspacePath) => boolean,
): SafeRefactorFailureDetail | null {
  if (step.transform.kind !== "verifiedPatch") return null;
  const id = step.stepId.trim();
  if (
    step.transform.mode === "lock_behavior" ||
    step.transform.intent === "add_characterization_tests" ||
    step.transform.policy?.allowTestFileEdits === true
  ) {
    return {
      code: "CHANGESET_CONFLICT",
      message: `Step '${id}' mixes behavior-locking/test edits into a composite changeset; complete lock_behavior tests in an independent transaction before production refactoring.`,
    };
  }
  if (isTestFilePath !== undefined) {
    for (const op of step.transform.operations) {
      const parsed = createWorkspacePath(op.path);
      if (parsed.ok && isTestFilePath(parsed.value)) {
        return {
          code: "CHANGESET_CONFLICT",
          message: `Step '${id}' targets test file '${parsed.value}' inside a composite production changeset; lock_behavior tests must run in an independent transaction first.`,
        };
      }
    }
  }
  return null;
}

function validateAndOrderSteps(
  steps: readonly CompositeChangeStepInput[],
  isTestFilePath?: (filePath: WorkspacePath) => boolean,
): Result<readonly CompositeChangeStepInput[], SafeRefactorFailureDetail> {
  if (steps.length === 0) return conflict("Composite changeset must contain at least one step.");
  if (steps.length > DEFAULT_COMPOSITE_MAX_STEPS) {
    return conflict(`Composite changeset exceeds maximum ${String(DEFAULT_COMPOSITE_MAX_STEPS)} steps.`);
  }
  const byId = new Map<string, CompositeChangeStepInput>();
  for (const step of steps) {
    const id = step.stepId.trim();
    if (id.length === 0) return conflict("Every composite step must have a non-empty stepId.");
    if (byId.has(id)) return conflict(`Duplicate composite stepId '${id}'.`);
    const testMixingErr = checkTestMixingGuard(step, isTestFilePath);
    if (testMixingErr !== null) return err(testMixingErr);
    byId.set(id, step);
  }

  for (const step of steps) {
    for (const dep of step.dependsOn ?? []) {
      if (!byId.has(dep)) return conflict(`Step '${step.stepId}' depends on unknown step '${dep}'.`);
      if (dep === step.stepId) return conflict(`Step '${step.stepId}' cannot depend on itself.`);
    }
  }

  const ordered: CompositeChangeStepInput[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (step: CompositeChangeStepInput): SafeRefactorFailureDetail | null => {
    const s = state.get(step.stepId);
    if (s === "done") return null;
    if (s === "visiting") {
      return { code: "CHANGESET_CONFLICT", message: `Cyclic step dependency detected involving '${step.stepId}'.` };
    }
    state.set(step.stepId, "visiting");
    for (const depId of step.dependsOn ?? []) {
      const depStep = byId.get(depId);
      if (depStep !== undefined) {
        const cycleErr = visit(depStep);
        if (cycleErr !== null) return cycleErr;
      }
    }
    state.set(step.stepId, "done");
    ordered.push(step);
    return null;
  };
  for (const step of steps) {
    const visitErr = visit(step);
    if (visitErr !== null) return err(visitErr);
  }
  return ok(ordered);
}

function buildAncestorMap(
  ordered: readonly CompositeChangeStepInput[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const ancestors = new Map<string, Set<string>>();
  for (const step of ordered) {
    const set = new Set<string>();
    for (const dep of step.dependsOn ?? []) {
      set.add(dep);
      for (const grand of ancestors.get(dep) ?? []) set.add(grand);
    }
    ancestors.set(step.stepId, set);
  }
  return ancestors;
}

function freezeBaselineFingerprints(
  workspaceRoot: string,
  files: readonly WorkspacePath[],
  readFileFingerprint: ReadWorkspaceFileFingerprintFn | undefined,
): Result<Readonly<Record<WorkspacePath, string | null>>, SafeRefactorFailureDetail> {
  const map: Record<WorkspacePath, string | null> = {};
  if (readFileFingerprint === undefined) {
    for (const file of files) map[file] = null;
    return ok(map);
  }
  for (const file of files) {
    const fp = readFileFingerprint({ workspaceRootPath: workspaceRoot, filePath: file });
    if (!fp.ok) {
      return err({ code: "WORKSPACE_INVALID", message: fp.error.message });
    }
    map[file] = fp.value;
  }
  return ok(map);
}

function summarizeCompositeStepsAndBudget(params: {
  readonly executableSteps: readonly CompositeChangeStepInput[];
  readonly mergedFromByStepId: ReadonlyMap<string, readonly string[]>;
  readonly maxFiles: number;
  readonly maxLines: number;
}): Result<{
  readonly stepEntries: readonly CompositeStepPlanEntry[];
  readonly affectedFiles: readonly WorkspacePath[];
  readonly deletedFiles: readonly WorkspacePath[];
  readonly totalEstimatedChangedLines: number;
}, SafeRefactorFailureDetail> {
  const stepEntries: CompositeStepPlanEntry[] = [];
  const affectedSet = new Set<WorkspacePath>();
  const deletedSet = new Set<WorkspacePath>();
  let totalEstimatedChangedLines = 0;

  for (const step of params.executableSteps) {
    const fpRes = inspectStepFileFootprint(step);
    if (!fpRes.ok) return fpRes;
    const mergedFrom = params.mergedFromByStepId.get(step.stepId);
    stepEntries.push({
      stepId: step.stepId,
      dependsOn: step.dependsOn ?? [],
      kind: step.transform.kind,
      readFiles: fpRes.value.readFiles,
      writeFiles: fpRes.value.writeFiles,
      deletedFiles: fpRes.value.deletedFiles,
      estimatedChangedLines: fpRes.value.estimatedChangedLines,
      ...(mergedFrom !== undefined ? { mergedFromStepIds: mergedFrom } : {}),
      summary: fpRes.value.summary,
    });
    for (const f of fpRes.value.writeFiles) affectedSet.add(f);
    for (const f of fpRes.value.deletedFiles) deletedSet.add(f);
    totalEstimatedChangedLines += fpRes.value.estimatedChangedLines;
  }

  const affectedFiles = [...affectedSet].sort(compareWorkspacePaths);
  const deletedFiles = [...deletedSet].sort(compareWorkspacePaths);
  if (affectedFiles.length > params.maxFiles) {
    return conflict(`Composite changeset touches ${String(affectedFiles.length)} files, exceeding budget maxTotalFiles=${String(params.maxFiles)}.`);
  }
  if (totalEstimatedChangedLines > params.maxLines) {
    return conflict(`Composite changeset estimated changed lines (${String(totalEstimatedChangedLines)}) exceeds budget maxTotalChangedLines=${String(params.maxLines)}.`);
  }
  return ok({ stepEntries, affectedFiles, deletedFiles, totalEstimatedChangedLines });
}

function canonicalFields(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

export function planCompositeChangeset(params: {
  readonly workspaceRoot: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly request: CompositeChangesetRequest;
  readonly readFileFingerprint?: ReadWorkspaceFileFingerprintFn;
  readonly isTestFilePath?: (filePath: WorkspacePath) => boolean;
}): Result<ResolvedCompositePlan, SafeRefactorFailureDetail> {
  const { workspaceRoot, projectUnit, isTestFilePath } = params;
  // Detach the authorized operations from mutable request objects before any async work.
  const request = structuredClone(params.request);
  const orderedRes = validateAndOrderSteps(request.steps, isTestFilePath);
  if (!orderedRes.ok) return orderedRes;
  const mergedRes = mergeOrRejectSameFileSteps(orderedRes.value, buildAncestorMap(orderedRes.value));
  if (!mergedRes.ok) return mergedRes;

  const { executableSteps, mergedSameFileCount, mergedFromByStepId } = mergedRes.value;
  const maxTotalFiles = Math.min(request.maxTotalFiles ?? DEFAULT_COMPOSITE_MAX_FILES, ABSOLUTE_COMPOSITE_MAX_FILES);
  const maxTotalChangedLines = Math.min(request.maxTotalChangedLines ?? DEFAULT_COMPOSITE_MAX_CHANGED_LINES, ABSOLUTE_COMPOSITE_MAX_CHANGED_LINES);
  const summaryRes = summarizeCompositeStepsAndBudget({
    executableSteps,
    mergedFromByStepId,
    maxFiles: maxTotalFiles,
    maxLines: maxTotalChangedLines,
  });
  if (!summaryRes.ok) return summaryRes;

  const frozenFpRes = freezeBaselineFingerprints(
    workspaceRoot,
    summaryRes.value.affectedFiles,
    params.readFileFingerprint,
  );
  if (!frozenFpRes.ok) return frozenFpRes;

  const tsconfigPath = projectUnit.configFiles[0];
  const payload = {
    schemaVersion: "1.0" as const,
    operation: "compositeChangeset" as const,
    projectId: projectUnit.projectId,
    ...(tsconfigPath !== undefined ? { tsconfigPath } : {}),
    intent: request.intent,
    maxTotalFiles,
    maxTotalChangedLines,
    orderedStepIds: executableSteps.map((s) => s.stepId),
    steps: summaryRes.value.stepEntries,
    affectedFiles: summaryRes.value.affectedFiles,
    deletedFiles: summaryRes.value.deletedFiles,
    expectedFileFingerprints: frozenFpRes.value,
    totalEstimatedChangedLines: summaryRes.value.totalEstimatedChangedLines,
    mergedSameFileCount,
    ...(request.structuralGoal !== undefined ? { structuralGoal: request.structuralGoal } : {}),
    limitations: [
      "Composite changeset executes all steps sequentially in one locked Git worktree and runs full verification gates once before atomic commit.",
      "Composite changeset prohibits mixing lock_behavior test creation with production refactoring.",
    ],
  };
  // Bind pre-merge dependencies and post-merge operations. Keep source text out of the receipt.
  const identity = {
    version: "composite-approval-v2", payload, orderedSteps: orderedRes.value, executableSteps,
  };
  const planFingerprint = crypto.createHash("sha256")
    .update(JSON.stringify(identity, canonicalFields)).digest("hex");
  return ok({ plan: { ...payload, planFingerprint }, executableSteps });
}
