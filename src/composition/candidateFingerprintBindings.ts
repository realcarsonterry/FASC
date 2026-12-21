import type { CandidateDriftTrackerPort } from "../modules/verification/public.js";
import {
  captureWorktreeContentSnapshot,
  compareWorktreeContentSnapshots,
} from "../platform/fs/candidateFingerprint.js";
import type { WorktreeContentSnapshot } from "../platform/fs/candidateFingerprint.js";
import { ok } from "../shared/result.js";
import type { Result } from "../shared/result.js";

export async function computeCandidateWorktreeFingerprint(
  worktreePath: string,
  excludeRelativeDirs?: readonly string[],
): Promise<Result<string, { readonly code: string; readonly message: string }>> {
  const captured = captureWorktreeContentSnapshot(
    worktreePath,
    excludeRelativeDirs !== undefined ? { excludeRelativeDirs } : undefined,
  );
  return captured.ok ? ok(captured.value.fingerprint) : captured;
}

export function createWorktreeCandidateDriftTracker(
  worktreePath: string,
  excludeRelativeDirs?: readonly string[],
): CandidateDriftTrackerPort {
  let beforeSnapshot: WorktreeContentSnapshot | null = null;
  const opts = excludeRelativeDirs !== undefined ? { excludeRelativeDirs } : undefined;
  return {
    captureBeforeTests(): void {
      const snap = captureWorktreeContentSnapshot(worktreePath, opts);
      beforeSnapshot = snap.ok ? snap.value : null;
    },
    checkAfterTests() {
      if (beforeSnapshot === null) {
        return { drifted: false, modifiedFiles: [], addedFiles: [], deletedFiles: [] };
      }
      const after = captureWorktreeContentSnapshot(worktreePath, opts);
      return after.ok
        ? compareWorktreeContentSnapshots(beforeSnapshot, after.value)
        : { drifted: false, modifiedFiles: [], addedFiles: [], deletedFiles: [] };
    },
  };
}

export function readHostPassEnvValuesForRedaction(keys: readonly string[]): readonly string[] {
  if (keys.length === 0) return [];
  const caseInsensitive = process.platform === "win32";
  const values: string[] = [];
  for (const key of keys) {
    const direct = process.env[key];
    if (direct !== undefined && direct.length > 0) {
      values.push(direct);
      continue;
    }
    if (caseInsensitive) {
      const lower = key.toLowerCase();
      for (const [envKey, envVal] of Object.entries(process.env)) {
        if (envVal !== undefined && envVal.length > 0 && envKey.toLowerCase() === lower) {
          values.push(envVal);
          break;
        }
      }
    }
  }
  return [...new Set(values)];
}
