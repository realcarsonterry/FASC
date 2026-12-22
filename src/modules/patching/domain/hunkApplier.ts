import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { normalizeToLf } from "./changedLineDiff.js";
import type { PatchTextHunk, PatchingError } from "./patchTypes.js";

export interface HunkApplyOutput {
  readonly content: string;
}

interface LocatedHunkMatch {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly oldText: string;
  readonly newText: string;
}

function locateHunkMatches(
  normalizedSource: string,
  hunks: readonly PatchTextHunk[],
  file?: WorkspacePath,
): Result<LocatedHunkMatch[], PatchingError> {
  const matches: LocatedHunkMatch[] = [];

  for (let index = 0; index < hunks.length; index += 1) {
    const hunk = hunks[index];
    if (hunk === undefined) {
      continue;
    }
    const oldText = normalizeToLf(hunk.oldText);
    if (oldText.length === 0) {
      return err({
        code: "EMPTY_HUNK_ANCHOR",
        message: `Hunk #${String(index + 1)} has an empty oldText anchor.`,
        ...(file !== undefined ? { file } : {}),
      });
    }

    const firstIndex = normalizedSource.indexOf(oldText);
    if (firstIndex === -1) {
      return err({
        code: "HUNK_NOT_FOUND",
        message: `Hunk #${String(index + 1)} oldText anchor was not found in target file.`,
        ...(file !== undefined ? { file } : {}),
      });
    }

    const secondIndex = normalizedSource.indexOf(oldText, firstIndex + 1);
    if (secondIndex !== -1) {
      return err({
        code: "HUNK_AMBIGUOUS_MATCH",
        message: `Hunk #${String(index + 1)} oldText anchor matched multiple locations in target file.`,
        ...(file !== undefined ? { file } : {}),
      });
    }

    matches.push({
      index,
      start: firstIndex,
      end: firstIndex + oldText.length,
      oldText,
      newText: normalizeToLf(hunk.newText),
    });
  }

  return ok(matches);
}

function checkOverlappingMatches(
  sortedMatches: readonly LocatedHunkMatch[],
  file?: WorkspacePath,
): PatchingError | null {
  for (let i = 1; i < sortedMatches.length; i += 1) {
    const previous = sortedMatches[i - 1];
    const current = sortedMatches[i];
    if (previous !== undefined && current !== undefined && current.start < previous.end) {
      return {
        code: "HUNK_OVERLAP",
        message: `Hunks #${String(previous.index + 1)} and #${String(current.index + 1)} overlap in target file.`,
        ...(file !== undefined ? { file } : {}),
      };
    }
  }
  return null;
}

export function applyTextHunks(
  originalContent: string,
  hunks: readonly PatchTextHunk[],
  file?: WorkspacePath,
): Result<HunkApplyOutput, PatchingError> {
  if (hunks.length === 0) {
    return err({
      code: "EMPTY_PATCH",
      message: "edit_hunks operation must contain at least one hunk.",
      ...(file !== undefined ? { file } : {}),
    });
  }

  const usesCrlf = originalContent.includes("\r\n");
  const normalizedSource = normalizeToLf(originalContent);
  const located = locateHunkMatches(normalizedSource, hunks, file);
  if (!located.ok) {
    return located;
  }

  const sortedMatches = [...located.value].sort((left, right) => left.start - right.start);
  const overlapError = checkOverlappingMatches(sortedMatches, file);
  if (overlapError !== null) {
    return err(overlapError);
  }

  let updated = normalizedSource;
  for (let i = sortedMatches.length - 1; i >= 0; i -= 1) {
    const match = sortedMatches[i];
    if (match === undefined) {
      continue;
    }
    updated = updated.slice(0, match.start) + match.newText + updated.slice(match.end);
  }

  const finalContent = usesCrlf ? updated.replace(/\n/g, "\r\n") : updated;
  return ok({ content: finalContent });
}
