import path from "node:path";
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
  let hasCapturedBefore = false;
  let beforeSnapshot: WorktreeContentSnapshot | null = null;
  let beforeCaptureError: string | null = null;
  const opts = excludeRelativeDirs !== undefined ? { excludeRelativeDirs } : undefined;
  return {
    captureBeforeTests(): void {
      if (hasCapturedBefore) {
        return;
      }
      hasCapturedBefore = true;
      const snap = captureWorktreeContentSnapshot(worktreePath, opts);
      if (snap.ok) {
        beforeSnapshot = snap.value;
        beforeCaptureError = null;
      } else {
        beforeSnapshot = null;
        beforeCaptureError = snap.error.message;
      }
    },
    checkAfterTests() {
      if (beforeSnapshot === null) {
        return {
          drifted: true,
          modifiedFiles: [],
          addedFiles: [],
          deletedFiles: [],
          captureFailureDetail:
            beforeCaptureError ??
            "Baseline candidate worktree snapshot was not captured before verification.",
        };
      }
      const after = captureWorktreeContentSnapshot(worktreePath, opts);
      if (!after.ok) {
        return {
          drifted: true,
          modifiedFiles: [],
          addedFiles: [],
          deletedFiles: [],
          captureFailureDetail: `Post-verification candidate snapshot failed: ${after.error.message}`,
        };
      }
      return compareWorktreeContentSnapshots(beforeSnapshot, after.value);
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
  return [...new Set(values)].sort((left, right) => right.length - left.length);
}

export function redactCandidateServiceMessage(
  text: string,
  worktreePath: string,
  passEnvKeys: readonly string[],
): string {
  let sanitized = text;
  const secretValues = readHostPassEnvValuesForRedaction(passEnvKeys);
  for (const secret of secretValues) {
    if (secret.length > 0) {
      sanitized = sanitized.split(secret).join("<redacted-env-value>");
    }
  }
  const trimmedRoot = worktreePath.trim().replace(/[\\/]+$/, "");
  if (trimmedRoot.length > 0) {
    const posixRoot = trimmedRoot.split(path.sep).join("/");
    sanitized = sanitized.split(trimmedRoot).join("<worktree>");
    if (posixRoot !== trimmedRoot) {
      sanitized = sanitized.split(posixRoot).join("<worktree>");
    }
  }
  return sanitized;
}
