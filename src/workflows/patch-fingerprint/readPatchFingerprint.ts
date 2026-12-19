import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { PatchFingerprintPort } from "./ports.js";
import type {
  PatchFingerprintError,
  PatchFingerprintReport,
  ReadPatchFingerprintInput,
} from "./types.js";

/**
 * Read-only patch fingerprint use case.
 *
 * Never writes, never executes target code, and never returns a host absolute path.
 */
export function runReadPatchFingerprint(
  port: PatchFingerprintPort,
  input: ReadPatchFingerprintInput,
): Result<PatchFingerprintReport, PatchFingerprintError> {
  const workspacePath = createWorkspacePath(input.filePath);
  if (!workspacePath.ok) {
    return err({ code: "INVALID_FILE_PATH", message: workspacePath.error.message });
  }

  const read = port.readFingerprint({
    workspaceRootPath: input.workspacePath,
    filePath: workspacePath.value,
  });
  if (!read.ok) {
    return err(read.error);
  }

  return ok({
    schemaVersion: "1.0",
    path: workspacePath.value,
    exists: read.value !== null,
    fingerprint: read.value,
  });
}
