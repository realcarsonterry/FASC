export {
  buildActionableFeedback,
  DEFAULT_MAX_FEEDBACK_ITEMS,
} from "./domain/actionableFeedback.js";
export {
  aggregateVerificationDecision,
  isValidExecutionAuthorization,
} from "./domain/aggregateDecision.js";
export {
  evaluateArchitectureFitnessDiff,
  isVerificationTestFilePath,
} from "./domain/architectureFitnessDiff.js";
export { diffPublicApiSnapshots } from "./domain/publicApiDiff.js";
export { diffTypeDiagnostics } from "./domain/typeCheckDiff.js";
export {
  DEFAULT_ARCHITECTURE_FITNESS_POLICY,
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  STANDALONE_VERIFY_POLICY,
  VERIFICATION_ESCAPE_HATCH_KINDS,
  VERIFICATION_LIMITATIONS,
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
  GatePolicyRule,
  GateReasonCode,
  GateStatus,
  ProjectTestEnvironmentFingerprint,
  ProjectTestGateDetails,
  PublicApiDiffResult,
  PublicApiExportChange,
  PublicApiGateDetails,
  TypeCheckDiffResult,
  TypeCheckGateDetails,
  VerificationArchitectureFitnessSnapshot,
  VerificationCompilerFingerprint,
  VerificationDecision,
  VerificationDependencyCycle,
  VerificationDiagnosticCategory,
  VerificationDiagnosticsSnapshot,
  VerificationDiagnosticsSummary,
  VerificationEscapeHatchFinding,
  VerificationEscapeHatchKind,
  VerificationExportCategory,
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
  VerificationTypeDiagnostic,
} from "./domain/verificationTypes.js";
export { runArchitectureFitnessGate } from "./gates/architectureFitnessGate.js";
export type { ArchitectureFitnessGateInput } from "./gates/architectureFitnessGate.js";
export { resolveDefaultNpmCommand, runProjectTestGate } from "./gates/projectTestGate.js";
export type { NpmCommandSpec, ProjectTestGateInput } from "./gates/projectTestGate.js";
export { runPublicApiGate } from "./gates/publicApiGate.js";
export type { PublicApiGateInput } from "./gates/publicApiGate.js";
export { runTypeCheckGate } from "./gates/typeCheckGate.js";
export type { TypeCheckGateInput } from "./gates/typeCheckGate.js";
export type {
  ArchitectureFitnessProviderPort,
  ControlledProcessError,
  ControlledProcessRequest,
  ControlledProcessResult,
  GateProviderError,
  MaybePromise,
  ProcessRunnerPort,
  PublicApiProviderPort,
  TypeDiagnosticsProviderPort,
} from "./ports.js";
export { runVerificationPipeline } from "./verificationPipeline.js";
export type { RunVerificationPipelineInput } from "./verificationPipeline.js";
