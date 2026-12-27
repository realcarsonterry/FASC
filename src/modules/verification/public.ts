export {
  buildActionableFeedback,
  DEFAULT_MAX_FEEDBACK_ITEMS,
} from "./domain/actionableFeedback.js";
export {
  aggregateVerificationDecision,
  getRequiredEnabledGates,
  isCandidateBuildAuthorized,
  isDependencyInstallAuthorized,
  isExecutableConfigAuthorized,
  isLocalToolchainAuthorized,
  isManagedServiceAuthorized,
  isValidExecutionAuthorization,
} from "./domain/aggregateDecision.js";
export {
  MANAGED_SERVICE_RESERVED_ENV_KEYS,
  collectManagedServiceReservedKeys,
  evaluateApplicationAlternativeVerification,
  isReservedFascControlKey,
  normalizeEnvKeyForPlatform,
  validatePassEnvKeys,
} from "./domain/testTargetPolicy.js";
export type {
  AlternativeVerificationEvaluation,
  PassEnvValidationError,
  PassEnvValidationErrorCode,
} from "./domain/testTargetPolicy.js";
export type {
  ApplicationAlternativeVerificationKind,
  CandidateDriftCheckResult,
  CandidateServiceHitEvidence,
  CommandArgvSpec,
  EnvPassThroughPurpose,
  ManagedServicePreparationFailureCode,
  ManagedServicePreparationOutcome,
  ManagedServiceProfile,
  ManagedServiceReadyProbeSpec,
  TestTarget,
  VerificationProvenance,
  VerificationTargetBinding,
} from "./domain/testTargetTypes.js";
export { evaluateArchitectureFitnessDiff } from "./domain/architectureFitnessDiff.js";
export {
  buildExternalDiagnosticKey,
  diffExternalDiagnostics,
} from "./domain/externalDiagnosticDiff.js";
export { resolveEffectiveVerificationPolicy } from "./domain/capabilityPolicy.js";
export type {
  EffectiveVerificationPolicyResult,
  PolicyDegradationNotice,
  ResolvePolicyOptions,
} from "./domain/capabilityPolicy.js";
export { diffPublicApiSnapshots } from "./domain/publicApiDiff.js";
export { checkTypeCheckComparability, diffTypeDiagnostics } from "./domain/typeCheckDiff.js";
export type { TypeCheckComparabilityResult } from "./domain/typeCheckDiff.js";
export {
  DEFAULT_ARCHITECTURE_FITNESS_POLICY,
  DEFAULT_EXTERNAL_CHECKS_POLICY,
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  STANDALONE_VERIFY_POLICY,
  VERIFICATION_LIMITATIONS,
  createEmptyExternalCheckCategorySummary,
} from "./domain/verificationTypes.js";
export type {
  ArchitectureFitnessDiffResult,
  ArchitectureFitnessGateDetails,
  ArchitectureFitnessGatePolicy,
  ArchitectureFitnessViolation,
  ArchitectureFitnessViolationCode,
  CompilerMismatchInfo,
  DecisionAggregationResult,
  ExecutionAuthorization,
  ExecutionAuthorizationScope,
  ExternalCheckCategorySummary,
  ExternalCheckDiffResult,
  ExternalCheckSkippedReasonCode,
  ExternalCheckSkippedToolNotice,
  ExternalCheckToolStatus,
  ExternalCheckToolSummary,
  ExternalChecksGateDetails,
  ExternalChecksGatePolicy,
  GatePolicyRule,
  GateReasonCode,
  GateStatus,
  ProjectTestEnvironmentFingerprint,
  ProjectTestGateDetails,
  PublicApiDiffResult,
  PublicApiExportChange,
  PublicApiGateDetails,
  PublicApiIncomparableReason,
  StructuralGoal,
  StructuralGoalEvaluation,
  StructuralGoalIntent,
  StructuralGoalMetric,
  StructuralGoalRequest,
  TypeCheckDiffResult,
  TypeCheckGateDetails,
  VerificationArchitectureFitnessSnapshot,
  VerificationBlockingUnknownFinding,
  VerificationCompilerFingerprint,
  VerificationDecision,
  VerificationDependencyCycle,
  VerificationDependencyEdge,
  VerificationDiagnosticCategory,
  VerificationDiagnosticToolchainSource,
  VerificationDiagnosticsComparability,
  VerificationDiagnosticsSnapshot,
  VerificationDiagnosticsSummary,
  VerificationEscapeHatchFinding,
  VerificationExportCategory,
  VerificationExternalChecksSnapshot,
  VerificationFeedbackItem,
  VerificationFileComplexityMetrics,
  VerificationGateDetails,
  VerificationGateId,
  VerificationGateReport,
  VerificationPolicy,
  VerificationPublicApiExportEntry,
  VerificationPublicApiSnapshot,
  VerificationReport,
  VerificationSourcePosition,
  VerificationSymbolComplexityMetric,
  VerificationTypeDiagnostic,
} from "./domain/verificationTypes.js";
export { runArchitectureFitnessGate } from "./gates/architectureFitnessGate.js";
export type { ArchitectureFitnessGateInput } from "./gates/architectureFitnessGate.js";
export { runExternalChecksGate } from "./gates/externalChecksGate.js";
export type { ExternalChecksGateInput } from "./gates/externalChecksGate.js";
export { runProjectTestGate } from "./gates/projectTestGate.js";
export type { ProjectTestGateInput } from "./gates/projectTestGate.js";
export { runPublicApiGate } from "./gates/publicApiGate.js";
export type { PublicApiGateInput } from "./gates/publicApiGate.js";
export { runTypeCheckGate } from "./gates/typeCheckGate.js";
export type { TypeCheckGateInput } from "./gates/typeCheckGate.js";
export type {
  ArchitectureFitnessProviderPort,
  CandidateDriftTrackerPort,
  ControlledProcessError,
  ControlledProcessRequest,
  ControlledProcessResult,
  ExternalChecksProviderPort,
  GateProviderError,
  MaybePromise,
  ProcessRunnerPort,
  ProjectTestCommandResolverInput,
  ProjectTestCommandResolverPort,
  ProjectTestProvenanceContext,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
} from "./ports.js";
export { runVerificationPipeline } from "./verificationPipeline.js";
export type { RunVerificationPipelineInput } from "./verificationPipeline.js";
