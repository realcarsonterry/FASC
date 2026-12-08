import type { WorkspacePath } from "../../../shared/workspacePath.js";

export const SARIF_MAX_FILE_BYTES = 16 * 1024 * 1024;
export const SARIF_SUPPORTED_VERSION = "2.1.0";

export const SARIF_SEVERITIES = ["error", "warning", "note"] as const;
export type SarifSeverity = (typeof SARIF_SEVERITIES)[number];

export const SARIF_CATEGORIES = [
  "security",
  "reliability",
  "maintainability",
  "unknown",
] as const;
export type SarifCategory = (typeof SARIF_CATEGORIES)[number];

export type SarifErrorCode =
  | "SARIF_FILE_NOT_FOUND"
  | "SARIF_FILE_TOO_LARGE"
  | "SARIF_INVALID_JSON"
  | "SARIF_UNSUPPORTED_VERSION"
  | "SARIF_INVALID_STRUCTURE"
  | "SARIF_PATH_OUTSIDE_WORKSPACE"
  | "SARIF_SYMLINK_ESCAPE"
  | "SARIF_IO_ERROR";

export interface SarifError {
  readonly code: SarifErrorCode;
  readonly message: string;
}

export interface NormalizedSarifFinding {
  readonly dedupeKey: string;
  readonly toolName: string;
  readonly toolVersion?: string;
  readonly ruleId: string;
  readonly severity: SarifSeverity;
  readonly category: SarifCategory;
  readonly file: WorkspacePath;
  readonly line?: number;
  readonly column?: number;
  readonly message: string;
  readonly cweIds?: readonly string[];
}

export interface SarifIngestionReport {
  readonly sourceFiles: readonly WorkspacePath[];
  readonly toolNames: readonly string[];
  readonly findings: readonly NormalizedSarifFinding[];
  readonly suppressedCount: number;
  readonly droppedOutsideWorkspaceCount: number;
  readonly duplicateCount: number;
  readonly limitations: readonly string[];
}

export interface IngestSarifInput {
  readonly workspaceRootAbs: string;
  readonly sarifPaths: readonly string[];
}

export type SarifUriResolver = (
  rawUri: string,
  uriBaseId: string | undefined,
  originalUriBaseIds: Readonly<Record<string, string>>,
) => WorkspacePath | null;

export interface ParsedSarifDocument {
  readonly toolNames: readonly string[];
  readonly findings: readonly NormalizedSarifFinding[];
  readonly suppressedCount: number;
  readonly droppedOutsideWorkspaceCount: number;
  readonly duplicateCount: number;
}
