export {
  aggregateVerificationDecision,
  isValidExecutionAuthorization,
} from "./domain/aggregateDecision.js";
export { diffPublicApiSnapshots } from "./domain/publicApiDiff.js";
export { diffTypeDiagnostics } from "./domain/typeCheckDiff.js";
export {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  STANDALONE_VERIFY_POLICY,
  VERIFICATION_LIMITATIONS,
} from "./domain/verificationTypes.js";
export type {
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
  VerificationCompilerFingerprint,
  VerificationDecision,
  VerificationDiagnosticCategory,
  VerificationDiagnosticsSnapshot,
  VerificationDiagnosticsSummary,
  VerificationExportCategory,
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
export { resolveDefaultNpmCommand, runProjectTestGate } from "./gates/projectTestGate.js";
export type { NpmCommandSpec, ProjectTestGateInput } from "./gates/projectTestGate.js";
export { runPublicApiGate } from "./gates/publicApiGate.js";
export type { PublicApiGateInput } from "./gates/publicApiGate.js";
export { runTypeCheckGate } from "./gates/typeCheckGate.js";
export type { TypeCheckGateInput } from "./gates/typeCheckGate.js";
export type {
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
