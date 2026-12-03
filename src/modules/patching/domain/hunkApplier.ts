import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { PatchTextHunk, PatchingError } from "./patchTypes.js";

export interface HunkApplyOutput {
  readonly content: string;
  readonly changedLines: number;
}

interface LocatedHunkMatch {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly oldText: string;
  readonly newText: string;
}

export function normalizeToLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function splitLogicalLines(text: string): readonly string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = normalizeToLf(text);
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n");
}

export function countLogicalLines(text: string): number {
  return splitLogicalLines(text).length;
}

export function countChangedLinesBetweenTexts(beforeText: string, afterText: string): number {
  const beforeLines = splitLogicalLines(beforeText);
  const afterLines = splitLogicalLines(afterText);

  let prefix = 0;
  const maxPrefix = Math.min(beforeLines.length, afterLines.length);
  while (prefix < maxPrefix && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  const maxSuffix = Math.min(beforeLines.length - prefix, afterLines.length - prefix);
  while (
    suffix < maxSuffix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const removedLines = beforeLines.length - prefix - suffix;
  const addedLines = afterLines.length - prefix - suffix;
  return removedLines + addedLines;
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
  let changedLines = 0;
  for (let i = sortedMatches.length - 1; i >= 0; i -= 1) {
    const match = sortedMatches[i];
    if (match === undefined) {
      continue;
    }
    updated = updated.slice(0, match.start) + match.newText + updated.slice(match.end);
    changedLines += countChangedLinesBetweenTexts(match.oldText, match.newText);
  }

  const finalContent = usesCrlf ? updated.replace(/\n/g, "\r\n") : updated;
  return ok({ content: finalContent, changedLines });
}
