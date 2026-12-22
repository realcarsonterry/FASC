export type TestTarget =
  | { readonly kind: "self-contained" }
  | { readonly kind: "managed-service"; readonly profileId: string }
  | { readonly kind: "external-service"; readonly proofRef?: string };

export type VerificationTargetBinding = "local" | "verified" | "unverified";

export interface VerificationProvenance {
  readonly candidateFingerprint: string;
  readonly toolchainFingerprint: string;
  readonly policyFingerprint: string;
  readonly targetBinding: VerificationTargetBinding;
  readonly limitations: readonly string[];
}

export type EnvPassThroughPurpose = "project_tests" | "candidate_build" | "managed_service";

export type ApplicationAlternativeVerificationKind = "project_tests";

export interface CommandArgvSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwdRelative?: string;
}

export interface ManagedServiceReadyProbeSpec {
  readonly path: string;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly identityHeaderInstanceId?: string;
  readonly identityHeaderFingerprint?: string;
  readonly identityJsonInstanceIdField?: string;
  readonly identityJsonFingerprintField?: string;
}

export interface ManagedServiceProfile {
  readonly profileId: string;
  readonly build?: CommandArgvSpec;
  readonly start: CommandArgvSpec;
  readonly readyProbe: ManagedServiceReadyProbeSpec;
  readonly port?: number;
  readonly portEnvKey?: string;
  readonly baseUrlEnvKey?: string;
  readonly buildOutputDirs?: readonly string[];
  readonly extraReservedEnvKeys?: readonly string[];
}

export interface CandidateServiceHitEvidence {
  readonly instanceId: string;
  readonly candidateFingerprint: string;
  readonly readyProbeVerified: boolean;
  readonly observedRequestCount: number;
  readonly identityMismatchDetail: string | null;
  readonly serviceExitedEarly: boolean;
}

export interface CandidateDriftCheckResult {
  readonly drifted: boolean;
  readonly modifiedFiles: readonly string[];
  readonly addedFiles: readonly string[];
  readonly deletedFiles: readonly string[];
  readonly captureFailureDetail?: string;
}

export type ManagedServicePreparationFailureCode =
  | "TEST_TARGET_UNVERIFIED"
  | "PORT_IN_USE"
  | "SERVICE_BUILD_FAILED"
  | "SERVICE_START_FAILED"
  | "SERVICE_READY_TIMEOUT"
  | "SERVICE_PROFILE_INVALID";

export type ManagedServicePreparationOutcome =
  | {
      readonly status: "ready";
      readonly instanceId: string;
      readonly candidateFingerprint: string;
      readonly serviceBaseUrl: string;
      readonly testEnvOverrides: Readonly<Record<string, string>>;
      readonly reservedEnvKeys: readonly string[];
      readonly getHitEvidence: () => CandidateServiceHitEvidence;
    }
  | {
      readonly status: "needs_approval";
      readonly missingScope:
        | "candidate_build_execution"
        | "managed_service_execution"
        | "project_test_execution";
      readonly message: string;
    }
  | {
      readonly status: "unverified";
      readonly code: ManagedServicePreparationFailureCode;
      readonly message: string;
      readonly candidateFingerprint?: string;
    };
