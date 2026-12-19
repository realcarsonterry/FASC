import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { PatchFingerprintError } from "./types.js";

export interface PatchFingerprintReadRequest {
  readonly workspaceRootPath: string;
  readonly filePath: WorkspacePath;
}

/**
 * Read-only boundary-aware fingerprint reader.
 *
 * The implementation is injected by `composition/` so this workflow never imports
 * `platform/`; it reuses the exact boundary + SHA-256 logic used by the patch writer,
 * guaranteeing that a fingerprint reported here matches the one the patcher verifies.
 */
export interface PatchFingerprintPort {
  readFingerprint(request: PatchFingerprintReadRequest): Result<string | null, PatchFingerprintError>;
}
