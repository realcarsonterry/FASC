import crypto from "node:crypto";
import path from "node:path";
import { captureWorktreeContentSnapshot } from "../../../platform/fs/candidateFingerprint.js";
import type {
  CandidateDriftCheckResult,
  CandidateServiceHitEvidence,
  ManagedServicePreparationOutcome,
  TestTarget,
  VerificationProvenance,
  VerificationTargetBinding,
} from "../domain/testTargetTypes.js";
import type { GateReasonCode, GateStatus, VerificationPolicy } from "../domain/verificationTypes.js";

export const SELF_CONTAINED_PROVENANCE_LIMITATION =
  "Test target 'self-contained' assumes tests exercise local worktree code directly and does not intercept outbound network connections to external services.";

export const UNVERIFIED_TARGET_LIMITATION =
  "Candidate target execution could not be verified; neither port reachability, plain HTTP 200 health checks, nor exit code 0 alone proves candidate execution.";

export function computePolicyFingerprint(
  policy: VerificationPolicy["projectTests"],
  testTarget: TestTarget,
): string {
  const payload = JSON.stringify({
    timeoutMs: policy.timeoutMs,
    maxStdoutBytes: policy.maxStdoutBytes,
    maxStderrBytes: policy.maxStderrBytes,
    testTarget,
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 16);
}

export function resolveCandidateFingerprint(
  workspaceRootAbs: string,
  providedFingerprint?: string,
): string {
  if (providedFingerprint !== undefined && providedFingerprint.length > 0) {
    return providedFingerprint;
  }
  const captured = captureWorktreeContentSnapshot(workspaceRootAbs);
  return captured.ok ? captured.value.fingerprint : "unavailable";
}

export function resolveToolchainFingerprint(provided?: string): string {
  return provided ?? `node:${process.version}|platform:${process.platform}`;
}

export function buildVerificationProvenance(params: {
  readonly candidateFingerprint: string;
  readonly toolchainFingerprint: string;
  readonly policyFingerprint: string;
  readonly targetBinding: VerificationTargetBinding;
  readonly limitations?: readonly string[];
}): VerificationProvenance {
  return {
    candidateFingerprint: params.candidateFingerprint,
    toolchainFingerprint: params.toolchainFingerprint,
    policyFingerprint: params.policyFingerprint,
    targetBinding: params.targetBinding,
    limitations: [...new Set(params.limitations ?? [])],
  };
}

export function readPassEnvValuesForRedaction(
  passedEnvKeys: readonly string[],
  sourceEnv: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  if (passedEnvKeys.length === 0) {
    return [];
  }
  const caseInsensitive = process.platform === "win32";
  const values: string[] = [];
  for (const key of passedEnvKeys) {
    const direct = sourceEnv[key];
    if (direct !== undefined && direct.length > 0) {
      values.push(direct);
      continue;
    }
    if (caseInsensitive) {
      const lower = key.toLowerCase();
      for (const [envKey, envVal] of Object.entries(sourceEnv)) {
        if (envVal !== undefined && envVal.length > 0 && envKey.toLowerCase() === lower) {
          values.push(envVal);
          break;
        }
      }
    }
  }
  return [...new Set(values)].sort((left, right) => right.length - left.length);
}

export function sanitizeOutputAndSecrets(
  text: string,
  roots: readonly string[],
  secretValues: readonly string[],
  maxChars: number,
): string {
  let sanitized = text;
  for (const secret of secretValues) {
    if (secret.length > 0) {
      sanitized = sanitized.split(secret).join("<redacted-env-value>");
    }
  }
  for (const root of roots) {
    if (root.length === 0) continue;
    const posixRoot = root.split(path.sep).join("/");
    sanitized = sanitized.split(root).join("<workspace>");
    if (posixRoot !== root) sanitized = sanitized.split(posixRoot).join("<workspace>");
  }
  const limit = Math.max(0, maxChars);
  return sanitized.length <= limit ? sanitized : `${sanitized.slice(0, limit)}\n...[truncated]`;
}

export function formatDriftFailureSummary(drift: CandidateDriftCheckResult): string {
  if (drift.captureFailureDetail !== undefined && drift.captureFailureDetail.length > 0) {
    return `Candidate source drift verification failed (${drift.captureFailureDetail}); verification invalidated and must roll back.`;
  }
  const parts: string[] = [];
  if (drift.modifiedFiles.length > 0) {
    parts.push(`modified=[${drift.modifiedFiles.slice(0, 5).join(", ")}]`);
  }
  if (drift.addedFiles.length > 0) {
    parts.push(`added=[${drift.addedFiles.slice(0, 5).join(", ")}]`);
  }
  if (drift.deletedFiles.length > 0) {
    parts.push(`deleted=[${drift.deletedFiles.slice(0, 5).join(", ")}]`);
  }
  return `Candidate source drift detected during candidate verification (${parts.join("; ")}); verification invalidated and must roll back.`;
}

export function evaluateManagedServicePostTestProof(params: {
  readonly managedOutcome: Extract<ManagedServicePreparationOutcome, { readonly status: "ready" }>;
  readonly expectedCandidateFingerprint: string;
  readonly baseOutcome: {
    readonly status: GateStatus;
    readonly reasonCode: GateReasonCode;
    readonly summary: string;
  };
}): {
  readonly status: GateStatus;
  readonly reasonCode: GateReasonCode;
  readonly summary: string;
  readonly targetBinding: VerificationTargetBinding;
  readonly limitations: readonly string[];
} {
  const hit: CandidateServiceHitEvidence = params.managedOutcome.getHitEvidence();
  const identityValid =
    hit.readyProbeVerified &&
    hit.candidateFingerprint === params.expectedCandidateFingerprint &&
    hit.identityMismatchDetail === null;

  if (!identityValid) {
    const detail =
      hit.identityMismatchDetail ??
      "Managed candidate service identity did not match the candidate worktree fingerprint.";
    return {
      status: "failed",
      reasonCode: "TEST_TARGET_UNVERIFIED",
      summary: `Managed candidate target identity verification failed: ${detail}`,
      targetBinding: "unverified",
      limitations: [UNVERIFIED_TARGET_LIMITATION],
    };
  }

  if (hit.serviceExitedEarly) {
    return {
      status: "failed",
      reasonCode: "TEST_TARGET_UNVERIFIED",
      summary: `Managed candidate service '${hit.instanceId}' exited before project test verification completed; candidate execution could not be verified.`,
      targetBinding: "unverified",
      limitations: [UNVERIFIED_TARGET_LIMITATION],
    };
  }

  if (params.baseOutcome.status === "passed" && hit.observedRequestCount <= 0) {
    return {
      status: "failed",
      reasonCode: "TEST_TARGET_UNVERIFIED",
      summary:
        "Project tests exited 0 without sending any verified request to the managed candidate service target; exit code 0 alone cannot prove the candidate service was tested.",
      targetBinding: "unverified",
      limitations: [UNVERIFIED_TARGET_LIMITATION],
    };
  }

  const verifiedBinding: VerificationTargetBinding =
    hit.observedRequestCount > 0 ? "verified" : "unverified";
  return {
    status: params.baseOutcome.status,
    reasonCode: params.baseOutcome.reasonCode,
    summary:
      verifiedBinding === "verified"
        ? `${params.baseOutcome.summary} Verified ${String(hit.observedRequestCount)} request(s) hit candidate instance '${hit.instanceId}'.`
        : params.baseOutcome.summary,
    targetBinding: verifiedBinding,
    limitations: verifiedBinding === "verified" ? [] : [UNVERIFIED_TARGET_LIMITATION],
  };
}
