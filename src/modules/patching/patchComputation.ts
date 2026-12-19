import fs from "node:fs";
import {
  computeContentFingerprint,
  preserveLineEndings,
} from "../../platform/fs/atomicWrite.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import {
  applyTextHunks,
  countChangedLinesBetweenTexts,
  countLogicalLines,
} from "./domain/hunkApplier.js";
import type { PatchFileOperation, PatchingError } from "./domain/patchTypes.js";

export interface ComputedPatchOperation {
  readonly operation: PatchFileOperation;
  readonly absolutePath: string;
  readonly action: "create" | "modify" | "delete";
  readonly changedLines: number;
  readonly beforeContent: string | null;
  readonly beforeFingerprint: string | null;
  readonly afterFingerprint: string | null;
  readonly nextContent: string | null;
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

function computeEditHunksOperation(
  op: Extract<PatchFileOperation, { readonly kind: "edit_hunks" }>,
  absolutePath: string,
  existing: { readonly content: string; readonly fingerprint: string },
): Result<ComputedPatchOperation, PatchingError> {
  const hunkApplied = applyTextHunks(existing.content, op.hunks, op.path);
  if (!hunkApplied.ok) {
    return hunkApplied;
  }
  return ok({
    operation: op,
    absolutePath,
    action: "modify",
    changedLines: hunkApplied.value.changedLines,
    beforeContent: existing.content,
    beforeFingerprint: existing.fingerprint,
    afterFingerprint: computeContentFingerprint(hunkApplied.value.content),
    nextContent: hunkApplied.value.content,
  });
}

export function computeSinglePatchOperation(
  op: PatchFileOperation,
  absolutePath: string,
): Result<ComputedPatchOperation, PatchingError> {
  if (op.kind === "create") {
    if (fs.existsSync(absolutePath)) {
      return err({
        code: "CREATE_TARGET_ALREADY_EXISTS",
        message: `Cannot create '${op.path}' because the file already exists.`,
        file: op.path,
      });
    }
    return ok({
      operation: op,
      absolutePath,
      action: "create",
      changedLines: countLogicalLines(op.content),
      beforeContent: null,
      beforeFingerprint: null,
      afterFingerprint: computeContentFingerprint(op.content),
      nextContent: op.content,
    });
  }

  const existing = readExistingForOperation(absolutePath, op.path, op.expectedBeforeFingerprint);
  if (!existing.ok) {
    return existing;
  }
  if (op.kind === "delete") {
    return ok({
      operation: op,
      absolutePath,
      action: "delete",
      changedLines: countLogicalLines(existing.value.content),
      beforeContent: existing.value.content,
      beforeFingerprint: existing.value.fingerprint,
      afterFingerprint: null,
      nextContent: null,
    });
  }
  if (op.kind === "replace_full") {
    const nextContent = preserveLineEndings(op.content, existing.value.content);
    return ok({
      operation: op,
      absolutePath,
      action: "modify",
      changedLines: countChangedLinesBetweenTexts(existing.value.content, nextContent),
      beforeContent: existing.value.content,
      beforeFingerprint: existing.value.fingerprint,
      afterFingerprint: computeContentFingerprint(nextContent),
      nextContent,
    });
  }

  if (op.kind === "edit_hunks") {
    return computeEditHunksOperation(op, absolutePath, existing.value);
  }

  // Compile-time exhaustiveness guard: adding a new PatchFileOperation kind without
  // handling it here must fail `npm run typecheck` instead of silently falling through
  // into the `edit_hunks` branch above.
  const unsupportedOperation: never = op;
  throw new Error(
    `Unsupported patch operation kind: ${JSON.stringify(unsupportedOperation)}`,
  );
}
