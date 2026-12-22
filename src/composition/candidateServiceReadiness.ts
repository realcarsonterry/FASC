import type { ManagedServiceReadyProbeSpec } from "../modules/verification/public.js";
import { probeLoopbackHttp } from "../platform/process/loopbackWitnessProxy.js";
import type { ManagedProcessHandle } from "../platform/process/managedProcess.js";
import { err, ok } from "../shared/result.js";
import type { Result } from "../shared/result.js";
import type { CandidateServiceError } from "../workflows/execute-safe-step/index.js";

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 50;
const SINGLE_PROBE_TIMEOUT_MS = 2_000;

function readJsonIdentityFields(
  body: string,
  probe: ManagedServiceReadyProbeSpec,
): { readonly instanceId: string | null; readonly candidateFingerprint: string | null } {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) {
      return { instanceId: null, candidateFingerprint: null };
    }
    const record = parsed as Record<string, unknown>;
    const inst = record[probe.identityJsonInstanceIdField ?? "instanceId"];
    const fp = record[probe.identityJsonFingerprintField ?? "candidateFingerprint"];
    return {
      instanceId: typeof inst === "string" ? inst : null,
      candidateFingerprint: typeof fp === "string" ? fp : null,
    };
  } catch {
    return { instanceId: null, candidateFingerprint: null };
  }
}

function extractProbeIdentity(
  headers: Readonly<Record<string, string>>,
  body: string,
  probe: ManagedServiceReadyProbeSpec,
): { readonly instanceId: string | null; readonly candidateFingerprint: string | null } {
  const instHeader = (probe.identityHeaderInstanceId ?? "x-fasc-instance-id").toLowerCase();
  const fpHeader = (probe.identityHeaderFingerprint ?? "x-fasc-candidate-fingerprint").toLowerCase();
  const headerInst = headers[instHeader] ?? null;
  const headerFp = headers[fpHeader] ?? null;
  if (headerInst !== null && headerFp !== null) {
    return { instanceId: headerInst, candidateFingerprint: headerFp };
  }
  const jsonIds = readJsonIdentityFields(body, probe);
  return {
    instanceId: headerInst ?? jsonIds.instanceId,
    candidateFingerprint: headerFp ?? jsonIds.candidateFingerprint,
  };
}

export async function waitForVerifiedReadyProbe(params: {
  readonly handle: ManagedProcessHandle;
  readonly backendPort: number;
  readonly instanceId: string;
  readonly candidateFingerprint: string;
  readonly readyProbe: ManagedServiceReadyProbeSpec;
  readonly signal?: AbortSignal;
}): Promise<Result<void, CandidateServiceError>> {
  let identityFailure: string | null = null;
  let readyVerified = false;
  const waitResult = await params.handle.waitUntil(
    async () => {
      const probed = await probeLoopbackHttp({
        port: params.backendPort,
        path: params.readyProbe.path,
        timeoutMs: SINGLE_PROBE_TIMEOUT_MS,
        ...(params.signal !== undefined ? { signal: params.signal } : {}),
      });
      if (!probed.ok || probed.value.statusCode < 200 || probed.value.statusCode >= 300) {
        return false;
      }
      const identity = extractProbeIdentity(
        probed.value.headers,
        probed.value.body,
        params.readyProbe,
      );
      if (
        identity.instanceId === params.instanceId &&
        identity.candidateFingerprint === params.candidateFingerprint
      ) {
        readyVerified = true;
        return true;
      }
      identityFailure = `Managed service ready probe (${params.readyProbe.path}) returned HTTP ${String(probed.value.statusCode)} without matching instanceId and candidateFingerprint; plain health checks cannot prove candidate identity.`;
      return true;
    },
    {
      timeoutMs: params.readyProbe.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
      pollIntervalMs: params.readyProbe.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    },
  );
  if (identityFailure !== null) {
    return err({ code: "TEST_TARGET_UNVERIFIED", message: identityFailure });
  }
  if (!readyVerified) {
    const code =
      !waitResult.ok && waitResult.error.code === "WAIT_TIMEOUT"
        ? "SERVICE_READY_TIMEOUT"
        : "SERVICE_START_FAILED";
    return err({
      code,
      message: !waitResult.ok ? waitResult.error.message : "Managed service failed readiness verification.",
    });
  }
  return ok(undefined);
}
