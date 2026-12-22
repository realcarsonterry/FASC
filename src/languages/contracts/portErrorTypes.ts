import type { LanguageId } from "../../shared/languageId.js";

export type LanguagePortErrorCode =
  | "PROJECT_DETECTION_FAILED"
  | "SESSION_OPEN_FAILED"
  | "ANALYSIS_FAILED"
  | "FILE_NOT_IN_PROJECT"
  | "SYMBOL_NOT_FOUND"
  | "INVALID_INPUT"
  | "TOOLCHAIN_UNAVAILABLE"
  | "EXECUTABLE_CONFIG_AUTH_REQUIRED"
  | "EXTERNAL_CHECK_FAILED"
  | "VERIFICATION_FAILED"
  | "DEPENDENCY_RESOLUTION_FAILED"
  | "TRANSFORM_UNSUPPORTED"
  | "TRANSFORM_FAILED"
  | "CAPABILITY_UNSUPPORTED";

export interface LanguagePortError {
  readonly code: LanguagePortErrorCode;
  readonly languageId: LanguageId;
  readonly message: string;
  readonly detail?: string;
  readonly causeCode?: string;
}
