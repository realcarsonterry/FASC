import type {
  ExternalCheckCategory,
  ExternalCheckTrustLevel,
  ExternalDiagnosticItem,
  ExternalDiagnosticRunResult,
} from "../../../languages/contracts/public.js";

export interface ExternalChecksGatePolicy {
  readonly enabledCategories: readonly ExternalCheckCategory[];
  readonly timeoutMsPerTool: number;
  readonly maxDiagnosticsPerTool: number;
}

export const DEFAULT_EXTERNAL_CHECKS_POLICY: ExternalChecksGatePolicy = {
  enabledCategories: ["lint", "security", "architecture_rule"],
  timeoutMsPerTool: 30_000,
  maxDiagnosticsPerTool: 500,
};

export type ExternalCheckSkippedReasonCode =
  | "TOOL_NOT_AVAILABLE"
  | "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED"
  | "EXTERNAL_CHECK_FAILED";

export interface ExternalCheckSkippedToolNotice {
  readonly toolId: string;
  readonly category: ExternalCheckCategory;
  readonly trustLevel: ExternalCheckTrustLevel;
  readonly reasonCode: ExternalCheckSkippedReasonCode;
  readonly detail: string;
}

export interface VerificationExternalChecksSnapshot {
  readonly runs: readonly ExternalDiagnosticRunResult[];
  readonly skippedTools: readonly ExternalCheckSkippedToolNotice[];
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

export interface ExternalCheckCategorySummary {
  readonly baselineCount: number;
  readonly candidateCount: number;
  readonly netNewCount: number;
}

export type ExternalCheckToolStatus =
  | "executed"
  | "skipped_unavailable"
  | "skipped_auth_required"
  | "failed_execution";

export interface ExternalCheckToolSummary {
  readonly tool: string;
  readonly toolVersion: string | null;
  readonly category: ExternalCheckCategory;
  readonly trustLevel: ExternalCheckTrustLevel;
  readonly status: ExternalCheckToolStatus;
  readonly baselineCount: number | null;
  readonly candidateCount: number | null;
  readonly netNewCount: number;
  readonly detail?: string;
}

export interface ExternalCheckDiffResult {
  readonly passed: boolean;
  readonly totalBaselineCount: number;
  readonly totalCandidateCount: number;
  readonly totalNetNewCount: number;
  readonly byCategory: Readonly<Record<ExternalCheckCategory, ExternalCheckCategorySummary>>;
  readonly netNewViolations: readonly ExternalDiagnosticItem[];
}

export interface ExternalChecksGateDetails {
  readonly kind: "external_checks";
  readonly mode: "diff" | "baseline_missing" | "no_tools_available";
  readonly totalBaselineCount: number | null;
  readonly totalCandidateCount: number | null;
  readonly netNewCount: number;
  readonly byCategory: Readonly<Record<ExternalCheckCategory, ExternalCheckCategorySummary>>;
  readonly tools: readonly ExternalCheckToolSummary[];
  readonly netNewViolations: readonly ExternalDiagnosticItem[];
  readonly limitations: readonly string[];
}

export function createEmptyExternalCheckCategorySummary(): Readonly<
  Record<ExternalCheckCategory, ExternalCheckCategorySummary>
> {
  return {
    lint: { baselineCount: 0, candidateCount: 0, netNewCount: 0 },
    security: { baselineCount: 0, candidateCount: 0, netNewCount: 0 },
    architecture_rule: { baselineCount: 0, candidateCount: 0, netNewCount: 0 },
  };
}
