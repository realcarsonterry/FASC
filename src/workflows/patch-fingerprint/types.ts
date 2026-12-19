export interface ReadPatchFingerprintInput {
  /** Host path of the target workspace root (never echoed back in output). */
  readonly workspacePath: string;
  /** Workspace-relative POSIX path of the file to fingerprint. */
  readonly filePath: string;
}

export interface PatchFingerprintReport {
  readonly schemaVersion: "1.0";
  /** Workspace-relative POSIX path, never a host absolute path. */
  readonly path: string;
  readonly exists: boolean;
  /** Lowercase SHA-256 hex of UTF-8 content with CRLF normalized to LF; null when absent. */
  readonly fingerprint: string | null;
}

export type PatchFingerprintErrorCode =
  | "INVALID_FILE_PATH"
  | "INVALID_WORKSPACE_PATH"
  | "WORKSPACE_ROOT_NOT_FOUND"
  | "WORKSPACE_ROOT_NOT_DIRECTORY"
  | "PATH_OUTSIDE_WORKSPACE"
  | "SYMLINK_ESCAPE"
  | "FS_READ_ERROR";

export interface PatchFingerprintError {
  readonly code: PatchFingerprintErrorCode;
  readonly message: string;
}
