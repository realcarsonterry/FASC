import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  EnvPassThroughPurpose,
  ManagedServiceProfile,
} from "./testTargetTypes.js";
import type {
  ExecutionAuthorization,
  VerificationGateId,
  VerificationGateReport,
  VerificationPolicy,
} from "./verificationTypes.js";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const MANAGED_SERVICE_RESERVED_ENV_KEYS: readonly string[] = [
  "PORT",
  "HOST",
  "BASE",
  "BASE_URL",
  "SERVICE_URL",
  "API_URL",
  "SERVER_URL",
  "FASC_INSTANCE_ID",
  "FASC_CANDIDATE_FINGERPRINT",
  "FASC_MANAGED_PORT",
  "FASC_MANAGED_BASE_URL",
  "FASC_MANAGED_HOST",
  "FASC_READY_URL",
  "FASC_TARGET_URL",
];

export type PassEnvValidationErrorCode =
  | "INVALID_ENV_KEY"
  | "RESERVED_ENV_KEY_CONFLICT"
  | "ENV_PASSTHROUGH_UNAUTHORIZED";

export interface PassEnvValidationError {
  readonly code: PassEnvValidationErrorCode;
  readonly key: string;
  readonly message: string;
}

export function normalizeEnvKeyForPlatform(key: string, platform: string): string {
  return platform === "win32" ? key.toLowerCase() : key;
}

export function isReservedFascControlKey(key: string): boolean {
  return key.toUpperCase().startsWith("FASC_");
}

export function collectManagedServiceReservedKeys(
  profile?: Pick<ManagedServiceProfile, "portEnvKey" | "baseUrlEnvKey" | "extraReservedEnvKeys">,
): readonly string[] {
  const keys = new Set<string>(MANAGED_SERVICE_RESERVED_ENV_KEYS);
  if (profile?.portEnvKey !== undefined && profile.portEnvKey.trim().length > 0) {
    keys.add(profile.portEnvKey.trim());
  }
  if (profile?.baseUrlEnvKey !== undefined && profile.baseUrlEnvKey.trim().length > 0) {
    keys.add(profile.baseUrlEnvKey.trim());
  }
  for (const extra of profile?.extraReservedEnvKeys ?? []) {
    if (extra.trim().length > 0) {
      keys.add(extra.trim());
    }
  }
  return [...keys];
}

function isAuthorizationValidForPassEnv(
  authorization: ExecutionAuthorization | undefined,
  normalizedKey: string,
  targetProcess: EnvPassThroughPurpose,
  platform: string,
): boolean {
  if (
    authorization === undefined ||
    authorization.granted !== true ||
    authorization.grantedBy.trim().length === 0
  ) {
    return false;
  }
  const allowedKeys = authorization.allowedEnvKeys;
  if (allowedKeys === undefined || allowedKeys.length === 0) {
    return false;
  }
  const allowedNormalized = new Set(
    allowedKeys.map((item) => normalizeEnvKeyForPlatform(item, platform)),
  );
  if (!allowedNormalized.has(normalizedKey)) {
    return false;
  }
  if (
    authorization.allowedEnvTargets !== undefined &&
    !authorization.allowedEnvTargets.includes(targetProcess)
  ) {
    return false;
  }
  return true;
}

export function validatePassEnvKeys(params: {
  readonly requestedKeys: readonly string[];
  readonly targetProcess: EnvPassThroughPurpose;
  readonly reservedKeys?: readonly string[];
  readonly platform: string;
  readonly authorization?: ExecutionAuthorization;
}): Result<readonly string[], PassEnvValidationError> {
  if (params.requestedKeys.length === 0) {
    return ok([]);
  }
  const reservedNormalized = new Map<string, string>();
  for (const reserved of params.reservedKeys ?? []) {
    reservedNormalized.set(normalizeEnvKeyForPlatform(reserved, params.platform), reserved);
  }

  const seenNormalized = new Set<string>();
  const accepted: string[] = [];

  for (const rawKey of params.requestedKeys) {
    if (!ENV_KEY_PATTERN.test(rawKey)) {
      return err({
        code: "INVALID_ENV_KEY",
        key: rawKey,
        message: `Environment pass-through key '${rawKey}' is invalid; only identifier key names (^[A-Za-z_][A-Za-z0-9_]*$) are permitted without '=' values or shell syntax.`,
      });
    }
    const normalized = normalizeEnvKeyForPlatform(rawKey, params.platform);
    if (isReservedFascControlKey(rawKey) || reservedNormalized.has(normalized)) {
      const conflictWith = reservedNormalized.get(normalized) ?? rawKey.toUpperCase();
      return err({
        code: "RESERVED_ENV_KEY_CONFLICT",
        key: rawKey,
        message: `Environment pass-through key '${rawKey}' conflicts with reserved managed-service/control key '${conflictWith}' (case-insensitive on Windows).`,
      });
    }
    if (
      !isAuthorizationValidForPassEnv(
        params.authorization,
        normalized,
        params.targetProcess,
        params.platform,
      )
    ) {
      return err({
        code: "ENV_PASSTHROUGH_UNAUTHORIZED",
        key: rawKey,
        message: `Environment pass-through key '${rawKey}' for '${params.targetProcess}' is not explicitly authorized.`,
      });
    }
    if (!seenNormalized.has(normalized)) {
      seenNormalized.add(normalized);
      accepted.push(rawKey);
    }
  }
  return ok(accepted);
}

export interface AlternativeVerificationEvaluation {
  readonly satisfied: boolean;
  readonly caveat: string | null;
}

export function evaluateApplicationAlternativeVerification(
  policy: VerificationPolicy,
  reportMap: ReadonlyMap<VerificationGateId, VerificationGateReport>,
): AlternativeVerificationEvaluation {
  if (
    policy.publicApi.allowApplicationAlternativeVerification === false ||
    policy.publicApi.applicationAlternativeVerification !== "project_tests"
  ) {
    return { satisfied: false, caveat: null };
  }
  const testReport = reportMap.get("project_tests");
  if (
    testReport === undefined ||
    testReport.status !== "passed" ||
    testReport.details.kind !== "project_tests"
  ) {
    return { satisfied: false, caveat: null };
  }
  const provenance = testReport.details.provenance;
  if (
    provenance === undefined ||
    (provenance.targetBinding !== "local" && provenance.targetBinding !== "verified")
  ) {
    return { satisfied: false, caveat: null };
  }
  return {
    satisfied: true,
    caveat: `Public API gate remained skipped (PUBLIC_API_APPLICATION_MODE) and was satisfied by bound alternative 'project_tests' verification (targetBinding=${provenance.targetBinding}).`,
  };
}
