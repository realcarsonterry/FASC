import {
  DEFAULT_REFACTOR_VERIFICATION_POLICY,
  isCandidateBuildAuthorized,
  isManagedServiceAuthorized,
  isValidExecutionAuthorization,
} from "../../modules/verification/public.js";
import type {
  ApplicationAlternativeVerificationKind,
  VerificationPolicy,
} from "../../modules/verification/public.js";
import type { PreparedChangeStep } from "./changeAdapter.js";
import type { ExecuteSafeRefactorStepInput, SafeRefactorFailureDetail } from "./types.js";

export interface ApplicationAlternativeCheckResult {
  readonly allowed: boolean;
  readonly alternativeKind?: ApplicationAlternativeVerificationKind;
  readonly blocker?: SafeRefactorFailureDetail;
}

export function resolveEffectiveBasePolicy(
  input: ExecuteSafeRefactorStepInput,
  step: PreparedChangeStep,
): VerificationPolicy {
  return (
    step.verificationPolicyOverride ??
    input.verificationPolicy ??
    DEFAULT_REFACTOR_VERIFICATION_POLICY
  );
}

function checkAlternativeTargetAndAuth(
  input: ExecuteSafeRefactorStepInput,
): SafeRefactorFailureDetail | null {
  if (!isValidExecutionAuthorization(input.executionAuthorization)) {
    return {
      code: "EXECUTION_AUTHORIZATION_REQUIRED",
      message:
        "Application-mode alternative verification ('project_tests') requires explicit project_test_execution authorization (--allow-exec / allowProjectTestExecution: true).",
    };
  }
  if (input.testTarget?.kind === "external-service") {
    return {
      code: "TEST_TARGET_UNVERIFIED",
      message:
        "Application-mode alternative verification cannot use an unverified 'external-service' test target; use 'managed-service' or 'self-contained'.",
    };
  }
  if (input.testTarget?.kind !== "managed-service") {
    return null;
  }
  if (!isManagedServiceAuthorized(input.executionAuthorization)) {
    return {
      code: "EXECUTION_AUTHORIZATION_REQUIRED",
      message:
        "Application-mode alternative verification with 'managed-service' requires explicit 'managed_service_execution' authorization.",
    };
  }
  if (
    input.serviceProfile?.build !== undefined &&
    !isCandidateBuildAuthorized(input.executionAuthorization)
  ) {
    return {
      code: "EXECUTION_AUTHORIZATION_REQUIRED",
      message:
        "Application-mode alternative verification with a managed service build step requires explicit 'candidate_build_execution' authorization.",
    };
  }
  return null;
}

export function checkApplicationAlternativeVerificationPreflight(
  input: ExecuteSafeRefactorStepInput,
  step: PreparedChangeStep,
): ApplicationAlternativeCheckResult {
  if (input.publicApiScope?.mode !== "application") {
    return { allowed: false };
  }
  const policy = resolveEffectiveBasePolicy(input, step);
  if (!policy.gates.public_api.enabled || !policy.gates.public_api.required) {
    return { allowed: false };
  }
  if (policy.publicApi.allowApplicationAlternativeVerification === false) {
    return {
      allowed: false,
      blocker: {
        code: "PUBLIC_API_APPLICATION_MODE",
        message:
          "Policy forbids alternative verification substitution for 'application' mode while the Public API gate is required.",
      },
    };
  }

  const altKind =
    input.alternativeVerification ?? policy.publicApi.applicationAlternativeVerification;
  if (altKind !== "project_tests") {
    return { allowed: false };
  }
  if (!policy.gates.project_tests.enabled) {
    return {
      allowed: false,
      blocker: {
        code: "PUBLIC_API_APPLICATION_MODE",
        message:
          "Alternative verification 'project_tests' cannot satisfy 'application' mode when the project_tests gate is disabled by policy.",
      },
    };
  }

  const authOrTargetBlocker = checkAlternativeTargetAndAuth(input);
  if (authOrTargetBlocker !== null) {
    return { allowed: false, blocker: authOrTargetBlocker };
  }
  return { allowed: true, alternativeKind: altKind };
}
