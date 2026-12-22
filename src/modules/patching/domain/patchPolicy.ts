import type { ProjectUnitId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { normalizeToLf } from "./changedLineDiff.js";
import {
  ABSOLUTE_MAX_PATCH_CHANGED_LINES,
  ABSOLUTE_MAX_PATCH_FILES,
  DEFAULT_PATCH_BLAST_RADIUS_POLICY,
} from "./patchTypes.js";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchFileOperation,
  PatchIntent,
  PatchingError,
} from "./patchTypes.js";

export type PatchTestPathPredicate = (filePath: WorkspacePath) => boolean;

export interface PatchPolicyValidationInput {
  readonly mode: PatchExecutionMode;
  readonly intent: PatchIntent;
  readonly operations: readonly PatchFileOperation[];
  readonly isTestFilePath: PatchTestPathPredicate;
  readonly totalChangedLines?: number;
}

export interface PatchPlanFingerprintPayload {
  readonly projectId?: ProjectUnitId;
  readonly tsconfigPath?: WorkspacePath;
  readonly mode: PatchExecutionMode;
  readonly intent: PatchIntent;
  readonly effectivePolicy: PatchBlastRadiusPolicy;
  readonly operations: readonly PatchFileOperation[];
}

function isValidPositiveBound(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= max;
}

export function resolveEffectiveBlastRadiusPolicy(
  mode: PatchExecutionMode,
  override?: Partial<PatchBlastRadiusPolicy>,
): Result<PatchBlastRadiusPolicy, PatchingError> {
  const maxFiles = override?.maxFiles ?? DEFAULT_PATCH_BLAST_RADIUS_POLICY.maxFiles;
  const maxTotalChangedLines =
    override?.maxTotalChangedLines ?? DEFAULT_PATCH_BLAST_RADIUS_POLICY.maxTotalChangedLines;
  const allowDeleteFiles =
    override?.allowDeleteFiles ?? DEFAULT_PATCH_BLAST_RADIUS_POLICY.allowDeleteFiles;
  const allowTestFileEdits =
    mode === "lock_behavior"
      ? true
      : (override?.allowTestFileEdits ?? DEFAULT_PATCH_BLAST_RADIUS_POLICY.allowTestFileEdits);

  if (!isValidPositiveBound(maxFiles, ABSOLUTE_MAX_PATCH_FILES)) {
    return err({
      code: "BLAST_RADIUS_EXCEEDED",
      message: `maxFiles (${String(maxFiles)}) must be an integer between 1 and ${String(ABSOLUTE_MAX_PATCH_FILES)}.`,
    });
  }

  if (!isValidPositiveBound(maxTotalChangedLines, ABSOLUTE_MAX_PATCH_CHANGED_LINES)) {
    return err({
      code: "BLAST_RADIUS_EXCEEDED",
      message: `maxTotalChangedLines (${String(maxTotalChangedLines)}) must be an integer between 1 and ${String(ABSOLUTE_MAX_PATCH_CHANGED_LINES)}.`,
    });
  }

  return ok({
    maxFiles,
    maxTotalChangedLines,
    allowDeleteFiles,
    allowTestFileEdits,
  });
}

function validateUniqueOperationPaths(
  operations: readonly PatchFileOperation[],
): PatchingError | null {
  const seenByLowerPath = new Map<string, WorkspacePath>();
  for (const op of operations) {
    const key = op.path.toLowerCase();
    const previous = seenByLowerPath.get(key);
    if (previous !== undefined) {
      return {
        code: "DUPLICATE_PATCH_PATH",
        message:
          previous === op.path
            ? `Patch contains duplicate operations targeting '${op.path}'.`
            : `Patch contains case-conflicting paths '${previous}' and '${op.path}'.`,
        file: op.path,
        conflictingPath: previous,
      };
    }
    seenByLowerPath.set(key, op.path);
  }
  return null;
}

function isDeleteOperation(op: PatchFileOperation): boolean {
  switch (op.kind) {
    case "create":
    case "replace_full":
    case "edit_hunks":
      return false;
    case "delete":
      return true;
    default: {
      // Compile-time exhaustiveness guard for `PatchFileOperation["kind"]`.
      const unsupportedOperation: never = op;
      throw new Error(
        `Unsupported patch operation kind: ${JSON.stringify(unsupportedOperation)}`,
      );
    }
  }
}

function validateSingleOperationPolicy(
  mode: PatchExecutionMode,
  op: PatchFileOperation,
  policy: PatchBlastRadiusPolicy,
  isTestFilePath: PatchTestPathPredicate,
): PatchingError | null {
  if (isDeleteOperation(op) && !policy.allowDeleteFiles) {
    return {
      code: "FILE_DELETE_FORBIDDEN",
      message: `Deleting file '${op.path}' is forbidden unless allowDeleteFiles is explicitly enabled.`,
      file: op.path,
    };
  }

  const isTestFile = isTestFilePath(op.path);
  if (mode === "lock_behavior" && !isTestFile) {
    return {
      code: "LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN",
      message: `Mode 'lock_behavior' only permits test files; non-test file '${op.path}' is forbidden.`,
      file: op.path,
    };
  }

  if (mode === "refactor" && isTestFile && !policy.allowTestFileEdits) {
    return {
      code: "TEST_FILE_EDIT_FORBIDDEN",
      message: `Editing test file '${op.path}' in 'refactor' mode is forbidden unless allowTestFileEdits is explicitly enabled.`,
      file: op.path,
    };
  }

  return null;
}

export function validatePatchPolicyAndBlastRadius(
  input: PatchPolicyValidationInput,
  policy: PatchBlastRadiusPolicy,
): Result<void, PatchingError> {
  if (input.operations.length === 0) {
    return err({
      code: "EMPTY_PATCH",
      message: "Patch must contain at least one file operation.",
    });
  }

  if (input.mode === "lock_behavior" && input.intent !== "add_characterization_tests") {
    return err({
      code: "LOCK_BEHAVIOR_NON_TEST_FILE_FORBIDDEN",
      message: `Mode 'lock_behavior' requires intent 'add_characterization_tests', received '${input.intent}'.`,
    });
  }

  const duplicateError = validateUniqueOperationPaths(input.operations);
  if (duplicateError !== null) {
    return err(duplicateError);
  }

  if (input.operations.length > policy.maxFiles) {
    return err({
      code: "BLAST_RADIUS_EXCEEDED",
      message: `Patch touches ${String(input.operations.length)} files, exceeding maxFiles limit (${String(policy.maxFiles)}).`,
    });
  }

  for (const op of input.operations) {
    const opError = validateSingleOperationPolicy(input.mode, op, policy, input.isTestFilePath);
    if (opError !== null) {
      return err(opError);
    }
  }

  if (
    input.totalChangedLines !== undefined &&
    input.totalChangedLines > policy.maxTotalChangedLines
  ) {
    return err({
      code: "BLAST_RADIUS_EXCEEDED",
      message: `Patch changes ${String(input.totalChangedLines)} lines, exceeding maxTotalChangedLines limit (${String(policy.maxTotalChangedLines)}).`,
    });
  }

  return ok(undefined);
}

function normalizeOperationForFingerprint(op: PatchFileOperation): object {
  switch (op.kind) {
    case "create":
      return {
        kind: "create",
        path: op.path,
        content: normalizeToLf(op.content),
      };
    case "replace_full":
      return {
        kind: "replace_full",
        path: op.path,
        expectedBeforeFingerprint: op.expectedBeforeFingerprint,
        content: normalizeToLf(op.content),
      };
    case "edit_hunks":
      return {
        kind: "edit_hunks",
        path: op.path,
        expectedBeforeFingerprint: op.expectedBeforeFingerprint,
        hunks: op.hunks.map((hunk) => ({
          oldText: normalizeToLf(hunk.oldText),
          newText: normalizeToLf(hunk.newText),
        })),
      };
    case "delete":
      return {
        kind: "delete",
        path: op.path,
        expectedBeforeFingerprint: op.expectedBeforeFingerprint,
      };
  }
}

export function validateApprovedDeleteScope(
  operations: readonly PatchFileOperation[],
  actualBeforeFingerprints: Readonly<Record<WorkspacePath, string | null>>,
  approvedDeleteFingerprints?: Readonly<Record<WorkspacePath, string>>,
  requiredDeleteApprovalPaths?: readonly WorkspacePath[],
): Result<void, PatchingError> {
  if (requiredDeleteApprovalPaths === undefined || requiredDeleteApprovalPaths.length === 0) {
    return ok(undefined);
  }
  const requiredSet = new Set<WorkspacePath>(requiredDeleteApprovalPaths);
  for (const op of operations) {
    if (op.kind !== "delete" || !requiredSet.has(op.path)) {
      continue;
    }
    const approvedFp = approvedDeleteFingerprints?.[op.path];
    const currentFp = actualBeforeFingerprints[op.path] ?? null;
    if (approvedFp === undefined || currentFp === null || approvedFp !== currentFp) {
      return err({
        code: "FILE_DELETE_FORBIDDEN",
        message: `Deleting risk-flagged file '${op.path}' is forbidden without a matching fingerprint-bound approval.`,
        file: op.path,
      });
    }
  }
  return ok(undefined);
}

export function serializePatchPlanForFingerprint(payload: PatchPlanFingerprintPayload): string {
  const sortedOperations = [...payload.operations].sort((left, right) =>
    compareWorkspacePaths(left.path, right.path),
  );
  return JSON.stringify({
    schemaVersion: "1.0",
    operation: "verifiedPatch",
    ...(payload.projectId !== undefined ? { projectId: payload.projectId } : {}),
    ...(payload.tsconfigPath !== undefined ? { tsconfigPath: payload.tsconfigPath } : {}),
    mode: payload.mode,
    intent: payload.intent,
    effectivePolicy: {
      maxFiles: payload.effectivePolicy.maxFiles,
      maxTotalChangedLines: payload.effectivePolicy.maxTotalChangedLines,
      allowDeleteFiles: payload.effectivePolicy.allowDeleteFiles,
      allowTestFileEdits: payload.effectivePolicy.allowTestFileEdits,
    },
    operations: sortedOperations.map(normalizeOperationForFingerprint),
  });
}
