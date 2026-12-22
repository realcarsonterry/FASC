import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { PatchingError } from "./patchTypes.js";

export interface DiffBudget {
  readonly maxBytes: number;
  readonly maxLines: number;
  readonly maxSteps: number;
  readonly maxEditDistance?: number;
}

export interface ChangedLineStats {
  readonly added: number;
  readonly removed: number;
}

export const DEFAULT_DIFF_BUDGET: DiffBudget = {
  maxBytes: 2 * 1024 * 1024,
  maxLines: 20_000,
  maxSteps: 2_000_000,
};

export function normalizeToLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function splitLogicalLines(text: string): readonly string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = normalizeToLf(text);
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n");
}

function measureUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function budgetExceededError(message: string): Result<never, PatchingError> {
  return err({ code: "DIFF_BUDGET_EXCEEDED", message });
}

function validateBudget(budget: DiffBudget): PatchingError | null {
  if (!Number.isInteger(budget.maxBytes) || budget.maxBytes < 1) {
    return { code: "DIFF_BUDGET_EXCEEDED", message: "Diff budget maxBytes must be a positive integer." };
  }
  if (!Number.isInteger(budget.maxLines) || budget.maxLines < 1) {
    return { code: "DIFF_BUDGET_EXCEEDED", message: "Diff budget maxLines must be a positive integer." };
  }
  if (!Number.isInteger(budget.maxSteps) || budget.maxSteps < 1) {
    return { code: "DIFF_BUDGET_EXCEEDED", message: "Diff budget maxSteps must be a positive integer." };
  }
  if (
    budget.maxEditDistance !== undefined &&
    (!Number.isInteger(budget.maxEditDistance) || budget.maxEditDistance < 0)
  ) {
    return {
      code: "DIFF_BUDGET_EXCEEDED",
      message: "Diff budget maxEditDistance must be a non-negative integer.",
    };
  }
  return null;
}

interface TrimmedLineWindow {
  readonly beforeMid: readonly string[];
  readonly afterMid: readonly string[];
}

function trimCommonPrefixAndSuffix(
  beforeLines: readonly string[],
  afterLines: readonly string[],
): TrimmedLineWindow {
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

  return {
    beforeMid: beforeLines.slice(prefix, beforeLines.length - suffix),
    afterMid: afterLines.slice(prefix, afterLines.length - suffix),
  };
}

interface FilteredSequences {
  readonly before: readonly string[];
  readonly after: readonly string[];
  readonly forcedRemoved: number;
  readonly forcedAdded: number;
}

function filterDisjointLines(
  beforeMid: readonly string[],
  afterMid: readonly string[],
): FilteredSequences {
  const afterSet = new Set(afterMid);
  const beforeSet = new Set(beforeMid);
  const before = beforeMid.filter((line) => afterSet.has(line));
  const after = afterMid.filter((line) => beforeSet.has(line));
  return {
    before,
    after,
    forcedRemoved: beforeMid.length - before.length,
    forcedAdded: afterMid.length - after.length,
  };
}

function selectMyersStartX(
  v: Int32Array,
  offset: number,
  d: number,
  k: number,
  n: number,
  m: number,
): number {
  const prevDown = k !== d ? (v[offset + k + 1] ?? -1) : -1;
  const prevRight = k !== -d ? (v[offset + k - 1] ?? -1) : -1;
  const downX = prevDown >= 0 && prevDown <= n && prevDown - k <= m ? prevDown : -1;
  const rightX = prevRight >= 0 && prevRight + 1 <= n && prevRight + 1 - k <= m ? prevRight + 1 : -1;
  return downX >= rightX ? downX : rightX;
}

interface SnakeOutcome {
  readonly x: number;
  readonly y: number;
  readonly steps: number;
  readonly exceeded: boolean;
}

function advanceMyersSnake(
  a: readonly string[],
  b: readonly string[],
  startX: number,
  startY: number,
  currentSteps: number,
  maxSteps: number,
): SnakeOutcome {
  let x = startX;
  let y = startY;
  let steps = currentSteps;
  while (x < a.length && y < b.length && a[x] === b[y]) {
    x += 1;
    y += 1;
    steps += 1;
    if (steps > maxSteps) {
      return { x, y, steps, exceeded: true };
    }
  }
  return { x, y, steps, exceeded: false };
}

function runBoundedMyersEditDistance(
  a: readonly string[],
  b: readonly string[],
  maxSteps: number,
  maxD: number,
): Result<number, PatchingError> {
  const n = a.length;
  const m = b.length;
  const v = new Int32Array(2 * maxD + 1);
  v.fill(-1);

  const initial = advanceMyersSnake(a, b, 0, 0, 0, maxSteps);
  if (initial.exceeded) {
    return budgetExceededError(`Line diff exceeded step budget (${String(maxSteps)}).`);
  }
  let steps = initial.steps;
  v[maxD] = initial.x;
  if (initial.x === n && initial.y === m) {
    return ok(0);
  }

  for (let d = 1; d <= maxD; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      steps += 1;
      if (steps > maxSteps) {
        return budgetExceededError(`Line diff exceeded step budget (${String(maxSteps)}).`);
      }
      const startX = selectMyersStartX(v, maxD, d, k, n, m);
      if (startX < 0) {
        v[maxD + k] = -1;
        continue;
      }
      const snake = advanceMyersSnake(a, b, startX, startX - k, steps, maxSteps);
      if (snake.exceeded) {
        return budgetExceededError(`Line diff exceeded step budget (${String(maxSteps)}).`);
      }
      steps = snake.steps;
      v[maxD + k] = snake.x;
      if (snake.x === n && snake.y === m) {
        return ok(d);
      }
    }
  }

  return budgetExceededError(`Line diff exceeded edit-distance budget (${String(maxD)}).`);
}

export function measureChangedLines(
  before: string,
  after: string,
  budget: DiffBudget = DEFAULT_DIFF_BUDGET,
): Result<ChangedLineStats, PatchingError> {
  const invalid = validateBudget(budget);
  if (invalid !== null) {
    return err(invalid);
  }

  const totalBytes = measureUtf8Bytes(before) + measureUtf8Bytes(after);
  if (totalBytes > budget.maxBytes) {
    return budgetExceededError(
      `Line diff input size (${String(totalBytes)} bytes) exceeds maxBytes budget (${String(budget.maxBytes)}).`,
    );
  }

  const beforeLines = splitLogicalLines(before);
  const afterLines = splitLogicalLines(after);
  const totalLines = beforeLines.length + afterLines.length;
  if (totalLines > budget.maxLines) {
    return budgetExceededError(
      `Line diff total lines (${String(totalLines)}) exceeds maxLines budget (${String(budget.maxLines)}).`,
    );
  }

  const { beforeMid, afterMid } = trimCommonPrefixAndSuffix(beforeLines, afterLines);
  if (beforeMid.length === 0 && afterMid.length === 0) {
    return ok({ added: 0, removed: 0 });
  }

  const filtered = filterDisjointLines(beforeMid, afterMid);
  const forcedTotal = filtered.forcedAdded + filtered.forcedRemoved;
  if (budget.maxEditDistance !== undefined && forcedTotal > budget.maxEditDistance) {
    return budgetExceededError(
      `Line diff edit distance (${String(forcedTotal)}+) exceeds maxEditDistance budget (${String(budget.maxEditDistance)}).`,
    );
  }

  if (filtered.before.length === 0 || filtered.after.length === 0) {
    const added = filtered.forcedAdded + filtered.after.length;
    const removed = filtered.forcedRemoved + filtered.before.length;
    if (budget.maxEditDistance !== undefined && added + removed > budget.maxEditDistance) {
      return budgetExceededError(
        `Line diff edit distance (${String(added + removed)}) exceeds maxEditDistance budget (${String(budget.maxEditDistance)}).`,
      );
    }
    return ok({ added, removed });
  }

  const maxEditLimit = filtered.before.length + filtered.after.length;
  const maxD =
    budget.maxEditDistance !== undefined
      ? Math.min(maxEditLimit, budget.maxEditDistance - forcedTotal)
      : maxEditLimit;
  const distanceResult = runBoundedMyersEditDistance(
    filtered.before,
    filtered.after,
    budget.maxSteps,
    maxD,
  );
  if (!distanceResult.ok) {
    return distanceResult;
  }

  const d = distanceResult.value;
  const delta = filtered.after.length - filtered.before.length;
  const added = filtered.forcedAdded + (d + delta) / 2;
  const removed = filtered.forcedRemoved + (d - delta) / 2;
  return ok({ added, removed });
}
