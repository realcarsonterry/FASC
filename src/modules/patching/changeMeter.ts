import fs from "node:fs";
import { computeContentFingerprint } from "../../platform/fs/atomicWrite.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { DEFAULT_DIFF_BUDGET, measureChangedLines } from "./domain/changedLineDiff.js";
import type { AppliedPatchFileRecord } from "./domain/patchTypes.js";

type MeterFailure = {
  readonly code: "CHANGESET_DIFF_UNAVAILABLE" | "CHANGESET_ACTUAL_BUDGET_EXCEEDED";
  readonly message: string;
};

export interface ChangeMeter {
  capture(files: readonly WorkspacePath[]): Result<void, MeterFailure>;
  measure(): Result<readonly AppliedPatchFileRecord[], MeterFailure>;
}

function unavailable(file: WorkspacePath): MeterFailure {
  return { code: "CHANGESET_DIFF_UNAVAILABLE", message: `Cannot measure '${file}' within the workspace and diff budget.` };
}

function read(boundary: WorkspaceBoundary, file: WorkspacePath): Result<string | null, MeterFailure> {
  const resolved = boundary.resolveInside(file);
  if (!resolved.ok) return err(unavailable(file));
  const { absolutePath } = resolved.value;
  try {
    const stat = fs.lstatSync(absolutePath, { throwIfNoEntry: false });
    if (!stat) return ok(null);
    if (!stat.isFile() || stat.size > DEFAULT_DIFF_BUDGET.maxBytes) return err(unavailable(file));
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(absolutePath));
    return text.includes("\0") ? err(unavailable(file)) : ok(text);
  } catch {
    return err(unavailable(file));
  }
}

function exceeded(message: string): MeterFailure {
  return { code: "CHANGESET_ACTUAL_BUDGET_EXCEEDED", message };
}

function measureFiles(
  boundary: WorkspaceBoundary,
  originals: ReadonlyMap<WorkspacePath, string | null>,
  maxLines: number,
): ReturnType<ChangeMeter["measure"]> {
  const files: AppliedPatchFileRecord[] = [];
  let total = 0;
  for (const path of [...originals.keys()].sort()) {
    const before = originals.get(path) ?? null;
    const current = read(boundary, path);
    if (!current.ok) return current;
    const after = current.value;
    if (before === after) continue;
    const diff = measureChangedLines(before ?? "", after ?? "");
    if (!diff.ok) return err(unavailable(path));
    const { added, removed } = diff.value;
    const changedLines = added + removed;
    total += changedLines;
    if (total > maxLines) return err(exceeded(`Composite changes at least ${total} lines (limit ${maxLines}).`));
    files.push({
      path, changedLines, addedLines: added, removedLines: removed,
      beforeFingerprint: before === null ? null : computeContentFingerprint(before),
      afterFingerprint: after === null ? null : computeContentFingerprint(after),
      action: before === null ? "create" : after === null ? "delete" : "modify",
    });
  }
  return ok(files);
}

/** One meter per transaction. Capture each file exactly once before its first write. */
export function createChangeMeter(root: string, maxFiles: number, maxLines: number): ChangeMeter {
  const boundary = createWorkspaceBoundary(root);
  const originals = new Map<WorkspacePath, string | null>();
  const failure = err<MeterFailure>({code:"CHANGESET_DIFF_UNAVAILABLE", message:"Invalid worktree boundary."});
  return {
    capture(files) {
      if (!boundary.ok) return failure;
      for (const file of files) {
        if (originals.has(file)) continue;
        if (originals.size >= maxFiles) return err(exceeded(`Composite exceeds ${maxFiles} distinct files.`));
        const before = read(boundary.value, file);
        if (!before.ok) return before;
        originals.set(file, before.value);
      }
      return ok(undefined);
    },
    measure: () => boundary.ok ? measureFiles(boundary.value, originals, maxLines) : failure,
  };
}
