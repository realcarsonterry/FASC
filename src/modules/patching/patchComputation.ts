import fs from "node:fs";
import {
  computeContentFingerprint,
  preserveLineEndings,
} from "../../platform/fs/atomicWrite.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { DEFAULT_DIFF_BUDGET, measureChangedLines } from "./domain/changedLineDiff.js";
import type { ChangedLineStats, DiffBudget } from "./domain/changedLineDiff.js";
import { applyTextHunks } from "./domain/hunkApplier.js";
import type { PatchFileOperation, PatchingError } from "./domain/patchTypes.js";

export interface ComputedPatchOperation {
  readonly operation: PatchFileOperation;
  readonly absolutePath: string;
  readonly action: "create" | "modify" | "delete";
  readonly changedLines: number;
  readonly addedLines: number;
  readonly removedLines: number;
  readonly beforeContent: string | null;
  readonly beforeFingerprint: string | null;
  readonly afterFingerprint: string | null;
  readonly nextContent: string | null;
}

function measureOperationDiff(
  beforeText: string,
  afterText: string,
  file: WorkspacePath,
  budget: DiffBudget,
): Result<ChangedLineStats, PatchingError> {
  const measured = measureChangedLines(beforeText, afterText, budget);
  if (!measured.ok) {
    return err({ ...measured.error, file });
  }
  return measured;
}

function readExistingForOperation(
  absolutePath: string,
  filePath: WorkspacePath,
  expectedBeforeFingerprint: string,
): Result<{ readonly content: string; readonly fingerprint: string }, PatchingError> {
  if (!fs.existsSync(absolutePath)) {
    return err({
      code: "TARGET_FILE_NOT_FOUND",
      message: `Target file '${filePath}' does not exist.`,
      file: filePath,
    });
  }
  let content: string;
  try {
    content = fs.readFileSync(absolutePath, "utf8");
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown read error.";
    return err({
      code: "FS_WRITE_FAILED",
      message: `Failed to read target file '${filePath}': ${detail}`,
      file: filePath,
    });
  }
  const fingerprint = computeContentFingerprint(content);
  if (fingerprint !== expectedBeforeFingerprint) {
    return err({
      code: "STALE_FILE_FINGERPRINT",
      message: `Target file '${filePath}' fingerprint does not match expectedBeforeFingerprint.`,
      file: filePath,
    });
  }
  return ok({ content, fingerprint });
}

function computeModifiedOperation(
  op: PatchFileOperation,
  absolutePath: string,
  existing: { readonly content: string; readonly fingerprint: string },
  nextContent: string,
  diffBudget: DiffBudget,
): Result<ComputedPatchOperation, PatchingError> {
  const diffStats = measureOperationDiff(existing.content, nextContent, op.path, diffBudget);
  if (!diffStats.ok) {
    return diffStats;
  }
  return ok({
    operation: op,
    absolutePath,
    action: "modify",
    changedLines: diffStats.value.added + diffStats.value.removed,
    addedLines: diffStats.value.added,
    removedLines: diffStats.value.removed,
    beforeContent: existing.content,
    beforeFingerprint: existing.fingerprint,
    afterFingerprint: computeContentFingerprint(nextContent),
    nextContent,
  });
}

function computeCreateOperation(
  op: Extract<PatchFileOperation, { readonly kind: "create" }>,
  absolutePath: string,
  diffBudget: DiffBudget,
): Result<ComputedPatchOperation, PatchingError> {
  if (fs.existsSync(absolutePath)) {
    return err({
      code: "CREATE_TARGET_ALREADY_EXISTS",
      message: `Cannot create '${op.path}' because the file already exists.`,
      file: op.path,
    });
  }
  const diffStats = measureOperationDiff("", op.content, op.path, diffBudget);
  if (!diffStats.ok) {
    return diffStats;
  }
  return ok({
    operation: op,
    absolutePath,
    action: "create",
    changedLines: diffStats.value.added + diffStats.value.removed,
    addedLines: diffStats.value.added,
    removedLines: diffStats.value.removed,
    beforeContent: null,
    beforeFingerprint: null,
    afterFingerprint: computeContentFingerprint(op.content),
    nextContent: op.content,
  });
}

function computeDeleteOperation(
  op: Extract<PatchFileOperation, { readonly kind: "delete" }>,
  absolutePath: string,
  existing: { readonly content: string; readonly fingerprint: string },
  diffBudget: DiffBudget,
): Result<ComputedPatchOperation, PatchingError> {
  const diffStats = measureOperationDiff(existing.content, "", op.path, diffBudget);
  if (!diffStats.ok) {
    return diffStats;
  }
  return ok({
    operation: op,
    absolutePath,
    action: "delete",
    changedLines: diffStats.value.added + diffStats.value.removed,
    addedLines: diffStats.value.added,
    removedLines: diffStats.value.removed,
    beforeContent: existing.content,
    beforeFingerprint: existing.fingerprint,
    afterFingerprint: null,
    nextContent: null,
  });
}

export function computeSinglePatchOperation(
  op: PatchFileOperation,
  absolutePath: string,
  diffBudget: DiffBudget = DEFAULT_DIFF_BUDGET,
): Result<ComputedPatchOperation, PatchingError> {
  if (op.kind === "create") {
    return computeCreateOperation(op, absolutePath, diffBudget);
  }

  const existing = readExistingForOperation(absolutePath, op.path, op.expectedBeforeFingerprint);
  if (!existing.ok) {
    return existing;
  }
  if (op.kind === "delete") {
    return computeDeleteOperation(op, absolutePath, existing.value, diffBudget);
  }
  if (op.kind === "replace_full") {
    const nextContent = preserveLineEndings(op.content, existing.value.content);
    return computeModifiedOperation(op, absolutePath, existing.value, nextContent, diffBudget);
  }
  if (op.kind === "edit_hunks") {
    const hunkApplied = applyTextHunks(existing.value.content, op.hunks, op.path);
    if (!hunkApplied.ok) {
      return hunkApplied;
    }
    return computeModifiedOperation(
      op,
      absolutePath,
      existing.value,
      hunkApplied.value.content,
      diffBudget,
    );
  }

  // Compile-time exhaustiveness guard: adding a new PatchFileOperation kind without
  // handling it here must fail `npm run typecheck` instead of silently falling through.
  const unsupportedOperation: never = op;
  throw new Error(
    `Unsupported patch operation kind: ${JSON.stringify(unsupportedOperation)}`,
  );
}
