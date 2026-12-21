import type { ProjectTestCommandResolution } from "../../languages/contracts/public.js";
import type { Result } from "../../shared/result.js";
import type {
  CandidateDriftCheckResult,
  ManagedServicePreparationOutcome,
  TestTarget,
} from "./domain/testTargetTypes.js";
import type {
  VerificationArchitectureFitnessSnapshot,
  VerificationDiagnosticsSnapshot,
  VerificationExternalChecksSnapshot,
  VerificationPublicApiSnapshot,
} from "./domain/verificationTypes.js";

export interface GateProviderError {
  readonly code: string;
  readonly message: string;
}

export type MaybePromise<T> = T | Promise<T>;

export interface TypeDiagnosticsProviderPort {
  collectBaseline?(): MaybePromise<Result<VerificationDiagnosticsSnapshot, GateProviderError>>;
  collectCandidate(): MaybePromise<Result<VerificationDiagnosticsSnapshot, GateProviderError>>;
}

export interface PublicApiProviderPort {
  captureBaseline?(): MaybePromise<Result<VerificationPublicApiSnapshot, GateProviderError>>;
  captureCandidate(): MaybePromise<Result<VerificationPublicApiSnapshot, GateProviderError>>;
}

export interface ArchitectureFitnessProviderPort {
  captureBaseline?(): MaybePromise<
    Result<VerificationArchitectureFitnessSnapshot, GateProviderError>
  >;
  captureCandidate(): MaybePromise<
    Result<VerificationArchitectureFitnessSnapshot, GateProviderError>
  >;
}

export interface ExternalChecksProviderPort {
  collectBaseline?(): MaybePromise<Result<VerificationExternalChecksSnapshot, GateProviderError>>;
  collectCandidate(): MaybePromise<Result<VerificationExternalChecksSnapshot, GateProviderError>>;
}

export interface ProjectTestCommandResolverInput {
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
}

export type ProjectTestCommandResolverPort = (
  input: ProjectTestCommandResolverInput,
) => MaybePromise<ProjectTestCommandResolution>;

export interface ControlledProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly envOverrides?: Readonly<Record<string, string>>;
  readonly extraAllowedEnvKeys?: readonly string[];
}

export interface ControlledProcessError {
  readonly code: "INVALID_COMMAND" | "INVALID_ENV_OVERRIDE" | "SPAWN_FAILED" | "ALREADY_ABORTED";
  readonly message: string;
  readonly systemCode?: string;
}

export interface ControlledProcessResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly outputTruncated: boolean;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly terminationReason: "completed" | "timed_out" | "aborted";
  readonly durationMs: number;
}

export interface ProcessRunnerPort {
  run(
    options: ControlledProcessRequest,
  ): Promise<Result<ControlledProcessResult, ControlledProcessError>>;
}

export interface CandidateDriftTrackerPort {
  captureBeforeTests(): MaybePromise<void>;
  checkAfterTests(): MaybePromise<CandidateDriftCheckResult>;
}

export interface ProjectTestProvenanceContext {
  readonly candidateFingerprint?: string;
  readonly toolchainFingerprint?: string;
  readonly policyFingerprint?: string;
  readonly testTarget?: TestTarget;
  readonly passEnvKeys?: readonly string[];
  readonly managedServiceOutcome?: ManagedServicePreparationOutcome;
  readonly candidateDriftTracker?: CandidateDriftTrackerPort;
}
