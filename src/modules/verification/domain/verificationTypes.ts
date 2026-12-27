import type { TestExecutionEvidence } from "./testExecutionEvidence.js";
import type { PolicyDisclosure, VerificationGateId } from "./verificationGates.js";
import type {
  ApiCoverage,
  ApiScopeMode,
  DiagnosticToolchainSource,
  DiagnosticsComparabilityContext,
  PublicExportIdentity,
  UnifiedAnalyzerConfigFingerprint,
  UnifiedAnalyzerInfo,
  UnifiedDiagnostic,
  UnifiedDiagnosticCategory,
  UnifiedDiagnosticsSnapshot,
  UnifiedDiagnosticsSummary,
  UnifiedPublicApiExportEntry,
  UnifiedPublicApiSnapshot,
  UnifiedPublicExportCategory,
  UnifiedSourcePosition,
} from "../../../languages/contracts/public.js";
import type { LanguageId } from "../../../shared/languageId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import { DEFAULT_ARCHITECTURE_FITNESS_POLICY } from "./architectureFitnessTypes.js";
import type {
  ArchitectureFitnessGateDetails,
  ArchitectureFitnessGatePolicy,
} from "./architectureFitnessTypes.js";
import { DEFAULT_EXTERNAL_CHECKS_POLICY } from "./externalChecksTypes.js";
import type {
  ExternalChecksGateDetails,
  ExternalChecksGatePolicy,
} from "./externalChecksTypes.js";
import type {
  ApplicationAlternativeVerificationKind,
  EnvPassThroughPurpose,
  TestTarget,
  VerificationProvenance,
} from "./testTargetTypes.js";

export type {
  ArchitectureFitnessDiffResult,
  ArchitectureFitnessGateDetails,
  ArchitectureFitnessGatePolicy,
  ArchitectureFitnessViolation,
  ArchitectureFitnessViolationCode,
  StructuralGoal,
  StructuralGoalEvaluation,
  StructuralGoalIntent,
  StructuralGoalMetric,
  StructuralGoalRequest,
  VerificationArchitectureFitnessSnapshot,
  VerificationBlockingUnknownFinding,
  VerificationDependencyCycle,
  VerificationDependencyEdge,
  VerificationEscapeHatchFinding,
  VerificationFileComplexityMetrics,
  VerificationSymbolComplexityMetric,
} from "./architectureFitnessTypes.js";
export { DEFAULT_ARCHITECTURE_FITNESS_POLICY } from "./architectureFitnessTypes.js";
export type {
  ExternalCheckCategorySummary,
  ExternalCheckDiffResult,
  ExternalCheckSkippedReasonCode,
  ExternalCheckSkippedToolNotice,
  ExternalCheckToolStatus,
  ExternalCheckToolSummary,
  ExternalChecksGateDetails,
  ExternalChecksGatePolicy,
  VerificationExternalChecksSnapshot,
} from "./externalChecksTypes.js";
export {
  DEFAULT_EXTERNAL_CHECKS_POLICY,
  createEmptyExternalCheckCategorySummary,
} from "./externalChecksTypes.js";

export type VerificationSourcePosition = UnifiedSourcePosition;
export type VerificationDiagnosticCategory = UnifiedDiagnosticCategory;
export type VerificationTypeDiagnostic = UnifiedDiagnostic;
export type VerificationDiagnosticsSummary = UnifiedDiagnosticsSummary;
export type VerificationDiagnosticsSnapshot = UnifiedDiagnosticsSnapshot;
export type VerificationExportCategory = UnifiedPublicExportCategory;
export type VerificationPublicApiExportEntry = UnifiedPublicApiExportEntry;
export type VerificationCompilerFingerprint = UnifiedAnalyzerConfigFingerprint;
export type VerificationPublicApiSnapshot = UnifiedPublicApiSnapshot;

export type { VerificationGateId } from "./verificationGates.js";

export type GateStatus = "passed" | "failed" | "skipped" | "needs_approval" | "inconclusive";
export type VerificationDecision =
  | "safe_to_commit"
  | "blocked"
  | "requires_human_approval"
  | "inconclusive";

export type GateReasonCode =
  | "PASSED"
  | "BASELINE_ERRORS_DISCLOSED" | "NEW_TYPE_ERRORS" | "STANDALONE_TYPE_ERRORS"
  | "DIAGNOSTICS_UNAVAILABLE" | "TOOLCHAIN_INCOMPARABLE"
  | "NO_BASELINE_SNAPSHOT" | "PUBLIC_API_ENTRY_NOT_FOUND" | "PUBLIC_API_UNAVAILABLE"
  | "COMPILER_FINGERPRINT_MISMATCH" | "BREAKING_PUBLIC_API_CHANGE" | "PUBLIC_API_ADDED_EXPORTS"
  | "API_IDENTITY_COLLISION" | "API_SIGNATURE_INCONCLUSIVE" | "API_SCOPE_INCOMPARABLE"
  | "BUILD_CONTEXT_UNRESOLVED"
  | "PUBLIC_API_APPLICATION_MODE" | "PUBLIC_API_SCOPE_CONFLICT"
  | "PUBLIC_API_SCOPE_INDETERMINATE" | "PUBLIC_API_SCOPE_ENTRY_REMOVED"
  | "PUBLIC_API_SCOPE_UNSUPPORTED"
  | "BLOCKING_UNKNOWN_ADDED" | "ANTI_CHEAT_ESCAPE_HATCH_ADDED" | "CYCLE_REGRESSION" | "CYCLE_NOT_REDUCED"
  | "COMPLEXITY_REGRESSION" | "STRUCTURAL_GOAL_UNMET" | "ARCHITECTURE_FITNESS_UNAVAILABLE"
  | "NEW_EXTERNAL_CHECK_VIOLATIONS"
  | "EXECUTABLE_CONFIG_AUTHORIZATION_REQUIRED"
  | "EXTERNAL_CHECK_FAILED"
  | "NO_TEST_RUNNER" | "DEFAULT_PLACEHOLDER" | "INVALID_PROJECT_MANIFEST"
  | "TOOL_NOT_AVAILABLE" | "UNSUPPORTED_BY_LANGUAGE" | "EXECUTION_AUTHORIZATION_REQUIRED"
  | "TEST_EXIT_NON_ZERO" | "TEST_TIMEOUT" | "TEST_ABORTED" | "TEST_RUNNER_UNAVAILABLE"
  | "NO_TESTS_EXECUTED" | "TEST_COUNT_UNVERIFIED" | "TEST_REPORT_INVALID"
  | "TEST_TARGET_UNVERIFIED" | "CANDIDATE_DRIFT"
  | "WORKSPACE_BOUNDARY_ERROR" | "SHORT_CIRCUITED" | "GATE_UNEXPECTED_ERROR";

export type ExecutionAuthorizationScope =
  | "project_test_execution"
  | "executable_config_execution"
  | "project_test_and_executable_config"
  | "local_toolchain_execution"
  | "candidate_build_execution"
  | "managed_service_execution"
  | "worktree_dependency_install";

export interface ExecutionAuthorization {
  readonly granted: true;
  readonly scope: ExecutionAuthorizationScope;
  readonly additionalScopes?: readonly ExecutionAuthorizationScope[];
  readonly grantedBy: string;
  readonly reason?: string;
  readonly allowedExecutableConfigTools?: readonly string[];
  readonly allowedEnvKeys?: readonly string[];
  readonly allowedEnvTargets?: readonly EnvPassThroughPurpose[];
}

export interface GatePolicyRule {
  readonly enabled: boolean;
  readonly required: boolean;
}

export interface VerificationPolicy {
  readonly gates: Readonly<Record<VerificationGateId, GatePolicyRule>>;
  readonly failFast: boolean;
  readonly typecheck: { readonly failOnBaselineErrors: boolean };
  readonly publicApi: {
    readonly failOnAddedExports: boolean;
    readonly allowApplicationAlternativeVerification?: boolean;
    readonly applicationAlternativeVerification?: ApplicationAlternativeVerificationKind;
  };
  readonly architectureFitness: ArchitectureFitnessGatePolicy;
  readonly externalChecks: ExternalChecksGatePolicy;
  readonly projectTests: {
    readonly requireTestEvidence?: boolean;
    readonly timeoutMs: number;
    readonly maxStdoutBytes: number;
    readonly maxStderrBytes: number;
    readonly summaryMaxChars: number;
  };
}

export const DEFAULT_REFACTOR_VERIFICATION_POLICY: VerificationPolicy = {
  gates: {
    typecheck: { enabled: true, required: true },
    public_api: { enabled: true, required: true },
    architecture_fitness: { enabled: true, required: true },
    external_checks: { enabled: true, required: false },
    project_tests: { enabled: true, required: true },
  },
  failFast: false,
  typecheck: { failOnBaselineErrors: false },
  publicApi: { failOnAddedExports: false },
  architectureFitness: DEFAULT_ARCHITECTURE_FITNESS_POLICY,
  externalChecks: DEFAULT_EXTERNAL_CHECKS_POLICY,
  projectTests: {
    timeoutMs: 60_000,
    maxStdoutBytes: 256 * 1024,
    maxStderrBytes: 256 * 1024,
    summaryMaxChars: 4_000,
  },
};

export const STANDALONE_VERIFY_POLICY: VerificationPolicy = {
  ...DEFAULT_REFACTOR_VERIFICATION_POLICY,
  gates: {
    typecheck: { enabled: true, required: true },
    public_api: { enabled: true, required: false },
    architecture_fitness: { enabled: false, required: false },
    external_checks: { enabled: false, required: false },
    project_tests: { enabled: true, required: true },
  },
};

export const VERIFICATION_LIMITATIONS: readonly string[] = [
  "Passing typecheck, public API diff, and project tests provides bounded evidence and cannot mathematically prove 100% behavioral equivalence.",
  "Subprocess execution isolates environment variables and bounds output/time, but is not an OS-level security sandbox.",
];

export interface TypeCheckDiffResult {
  readonly mode: "diff" | "standalone";
  readonly baselineErrorCount: number | null;
  readonly candidateErrorCount: number;
  readonly preExistingErrors: readonly VerificationTypeDiagnostic[];
  readonly newErrors: readonly VerificationTypeDiagnostic[];
  readonly resolvedErrors: readonly VerificationTypeDiagnostic[];
  readonly candidateWarningCount: number;
}

export interface PublicApiExportChange {
  readonly entryFile: WorkspacePath;
  readonly name: string;
  readonly identity: PublicExportIdentity;
  readonly beforeCategory: VerificationExportCategory;
  readonly afterCategory: VerificationExportCategory;
  readonly beforeSignature: string;
  readonly afterSignature: string;
  readonly beforeComparisonSignature: string | null;
  readonly afterComparisonSignature: string | null;
}

export interface CompilerMismatchInfo {
  readonly baselineLanguageId: LanguageId;
  readonly candidateLanguageId: LanguageId;
  readonly baselineAnalyzer: UnifiedAnalyzerInfo;
  readonly candidateAnalyzer: UnifiedAnalyzerInfo;
  readonly baselineFingerprintHash: string;
  readonly candidateFingerprintHash: string;
  readonly changedConfigOptions: readonly string[];
}

/**
 * Why two public API snapshots may not be compared at all. Every value maps to a
 * stable gate reason code; the comparator never silently degrades to "changed".
 */
export type PublicApiIncomparableReason =
  | "SNAPSHOT_SCHEMA_MISMATCH"
  | "IDENTITY_VERSION_MISMATCH"
  | "SCOPE_INCOMPARABLE"
  | "TOOLCHAIN_MISMATCH"
  | "IDENTITY_COLLISION"
  | "SIGNATURE_INCONCLUSIVE"
  | "BUILD_CONDITION_MISMATCH";

export interface PublicApiDiffResult {
  readonly comparable: boolean;
  readonly incomparableReason: PublicApiIncomparableReason | null;
  readonly incomparableDetail: string | null;
  readonly compilerMismatch: CompilerMismatchInfo | null;
  readonly added: readonly VerificationPublicApiExportEntry[];
  readonly removed: readonly VerificationPublicApiExportEntry[];
  readonly changed: readonly PublicApiExportChange[];
}

export type VerificationDiagnosticToolchainSource = DiagnosticToolchainSource;
export type VerificationDiagnosticsComparability = DiagnosticsComparabilityContext;

export interface TypeCheckGateDetails {
  readonly kind: "typecheck";
  readonly mode: "diff" | "standalone";
  readonly baselineErrorCount: number | null;
  readonly candidateErrorCount: number;
  readonly preExistingErrorCount: number;
  readonly newErrorCount: number;
  readonly resolvedErrorCount: number;
  readonly newErrors: readonly VerificationTypeDiagnostic[];
  readonly baselineDisclosed: boolean;
  readonly toolchainSource?: VerificationDiagnosticToolchainSource;
  readonly analyzerName?: string;
  readonly analyzerVersion?: string;
  readonly incomparableDetail?: string | null;
}

export interface PublicApiGateDetails {
  readonly kind: "public_api";
  readonly mode: "diff" | "baseline_missing";
  readonly candidateExportCount: number | null;
  /** Resolved protection-scope mode, or `null` when no snapshot could be captured. */
  readonly scopeMode: ApiScopeMode | null;
  /** Honest disclosure of what the resolved scope does and does not protect. */
  readonly coverage: ApiCoverage | null;
  /**
   * Named identities (`<workspacePath>::<exportName>`) of baseline/candidate exports outside
   * the resolved protection scope. A narrow scope must disclose them explicitly; an empty
   * array means the gate saw no uncovered export (never a fabricated coverage percentage).
   */
  readonly uncoveredExports: readonly string[];
  readonly added: readonly VerificationPublicApiExportEntry[];
  readonly removed: readonly VerificationPublicApiExportEntry[];
  readonly changed: readonly PublicApiExportChange[];
  readonly compilerMismatch: CompilerMismatchInfo | null;
  readonly incomparableReason: PublicApiIncomparableReason | null;
  readonly incomparableDetail: string | null;
}

export interface ProjectTestEnvironmentFingerprint {
  readonly platform: string;
  readonly nodeVersion: string;
  readonly allowedEnvKeys: readonly string[];
  readonly overrideEnvKeys: readonly string[];
  readonly passedEnvKeys?: readonly string[];
}

export interface ProjectTestGateDetails {
  readonly executionEvidence?: TestExecutionEvidence;
  readonly kind: "project_tests";
  readonly scriptPresent: boolean;
  readonly testScript: string | null;
  readonly authorized: boolean;
  readonly commandDisplay: string | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly terminationReason: "completed" | "timed_out" | "aborted" | null;
  readonly timedOut: boolean;
  readonly durationMs: number | null;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly stdoutSummary: string;
  readonly stderrSummary: string;
  readonly environmentFingerprint: ProjectTestEnvironmentFingerprint | null;
  readonly testTarget?: TestTarget;
  readonly provenance?: VerificationProvenance;
}

export type VerificationGateDetails =
  | TypeCheckGateDetails
  | PublicApiGateDetails
  | ArchitectureFitnessGateDetails
  | ExternalChecksGateDetails
  | ProjectTestGateDetails;

export interface VerificationFeedbackItem {
  readonly gateId: VerificationGateId;
  readonly code: string;
  readonly file: WorkspacePath | null;
  readonly line: number | null;
  readonly message: string;
  readonly suggestedFix: string;
}

export interface VerificationGateReport {
  readonly gateId: VerificationGateId;
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly durationMs: number;
  readonly warnings: readonly string[];
  readonly details: VerificationGateDetails;
}

export interface DecisionAggregationResult {
  readonly decision: VerificationDecision;
  readonly reason: string;
  readonly requiredGates: readonly VerificationGateId[];
  readonly blockingGates: readonly VerificationGateId[];
  readonly approvalPendingGates: readonly VerificationGateId[];
  readonly inconclusiveOrMissingGates: readonly VerificationGateId[];
  readonly optionalCaveats: readonly string[];
}

export interface VerificationReportSummary {
  readonly totalGates: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly needsApproval: number;
  readonly inconclusive: number;
}

export interface VerificationReport {
  readonly policyDisclosure?: PolicyDisclosure;
  readonly schemaVersion: "1.0";
  readonly decision: VerificationDecision;
  readonly decisionReason: string;
  readonly policy: VerificationPolicy;
  readonly gates: readonly VerificationGateReport[];
  readonly summary: VerificationReportSummary;
  readonly actionableFeedback: readonly VerificationFeedbackItem[];
  readonly limitations: readonly string[];
  readonly provenance?: VerificationProvenance;
}
