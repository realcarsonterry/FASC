import crypto from "node:crypto";
import path from "node:path";
import { collectManagedServiceReservedKeys } from "../modules/verification/public.js";
import type { ManagedServiceReadyProbeSpec } from "../modules/verification/public.js";
import { createWorkspaceBoundary } from "../platform/fs/workspaceBoundary.js";
import {
  allocateLoopbackPort,
  probeLoopbackHttp,
  startLoopbackWitnessProxy,
} from "../platform/process/loopbackWitnessProxy.js";
import type { LoopbackWitnessProxyHandle } from "../platform/process/loopbackWitnessProxy.js";
import { spawnManagedProcess } from "../platform/process/managedProcess.js";
import type { ManagedProcessHandle } from "../platform/process/managedProcess.js";
import { runProcess } from "../platform/process/runProcess.js";
import { err, ok } from "../shared/result.js";
import type { Result } from "../shared/result.js";
import type {
  CandidateServiceError,
  CandidateServiceLease,
  StartCandidateServicePlan,
} from "../workflows/execute-safe-step/index.js";

import {
  computeCandidateWorktreeFingerprint,
  createWorktreeCandidateDriftTracker,
  readHostPassEnvValuesForRedaction,
} from "./candidateFingerprintBindings.js";
import { loadManagedServiceProfileFromWorkspace } from "./managedServiceProfileLoader.js";

export {
  computeCandidateWorktreeFingerprint,
  createWorktreeCandidateDriftTracker,
  loadManagedServiceProfileFromWorkspace,
  readHostPassEnvValuesForRedaction,
};

const DEFAULT_BUILD_TIMEOUT_MS = 120_000;
const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 50;
const SINGLE_PROBE_TIMEOUT_MS = 2_000;
const DEFAULT_BUILD_MAX_BYTES = 256 * 1024;

function resolveWorktreeCwd(
  worktreePath: string,
  cwdRelative: string | undefined,
): Result<string, CandidateServiceError> {
  const boundary = createWorkspaceBoundary(worktreePath);
  if (!boundary.ok) {
    return err({ code: "SERVICE_PROFILE_INVALID", message: boundary.error.message });
  }
  if (cwdRelative === undefined || cwdRelative === ".") {
    return ok(boundary.value.canonicalRoot);
  }
  const resolved = boundary.value.resolveInside(cwdRelative);
  if (!resolved.ok) {
    return err({
      code: "SERVICE_PROFILE_INVALID",
      message: `Service profile cwdRelative '${cwdRelative}' escapes worktree boundary.`,
    });
  }
  return ok(path.resolve(resolved.value.absolutePath));
}

async function runCandidateBuildStep(
  plan: StartCandidateServicePlan,
  signal?: AbortSignal,
): Promise<Result<void, CandidateServiceError>> {
  const buildSpec = plan.profile.build;
  if (buildSpec === undefined) return ok(undefined);
  const cwd = resolveWorktreeCwd(plan.worktreePath, buildSpec.cwdRelative);
  if (!cwd.ok) return cwd;

  const result = await runProcess({
    command: buildSpec.command,
    args: buildSpec.args,
    cwd: cwd.value,
    timeoutMs: DEFAULT_BUILD_TIMEOUT_MS,
    maxStdoutBytes: DEFAULT_BUILD_MAX_BYTES,
    maxStderrBytes: DEFAULT_BUILD_MAX_BYTES,
    envOverrides: { CI: "true", NO_COLOR: "1", ...plan.dependencyEnvOverrides },
    ...(plan.buildPassEnvKeys.length > 0 ? { extraAllowedEnvKeys: plan.buildPassEnvKeys } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!result.ok) {
    return err({
      code: "SERVICE_BUILD_FAILED",
      message: `Candidate build failed [${result.error.code}]: ${result.error.message}`,
    });
  }
  if (result.value.timedOut) {
    return err({ code: "SERVICE_BUILD_FAILED", message: `Candidate build timed out after ${String(result.value.durationMs)}ms.` });
  }
  if (result.value.aborted) {
    return err({ code: "SERVICE_BUILD_FAILED", message: `Candidate build was aborted after ${String(result.value.durationMs)}ms.` });
  }
  if (result.value.exitCode !== 0) {
    const firstLine = (result.value.stderr.trim() || result.value.stdout.trim()).split(/\r?\n/)[0]?.slice(0, 200) ?? "";
    const detail = firstLine.length > 0 ? `: ${firstLine}` : "";
    return err({
      code: "SERVICE_BUILD_FAILED",
      message: `Candidate build exited with code ${String(result.value.exitCode ?? "null")}${detail}`,
    });
  }
  return ok(undefined);
}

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

async function waitForVerifiedReadyProbe(params: {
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

function createManagedServiceLease(params: {
  readonly plan: StartCandidateServicePlan;
  readonly instanceId: string;
  readonly handle: ManagedProcessHandle;
  readonly proxy: LoopbackWitnessProxyHandle;
}): CandidateServiceLease {
  const { plan, instanceId, handle, proxy } = params;
  const portEnvKey = plan.profile.portEnvKey ?? "PORT";
  const baseUrlEnvKey = plan.profile.baseUrlEnvKey ?? "BASE";
  let stopPromise: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopPromise === null) {
      stopPromise = (async () => {
        let proxyErr: unknown = null;
        try {
          await proxy.stop();
        } catch (error: unknown) {
          proxyErr = error;
        }
        await handle.stop();
        if (proxyErr !== null) throw proxyErr;
      })();
    }
    return stopPromise;
  };
  return {
    instanceId,
    candidateFingerprint: plan.candidateFingerprint,
    serviceBaseUrl: proxy.baseUrl,
    servicePort: proxy.port,
    reservedEnvKeys: collectManagedServiceReservedKeys(plan.profile),
    testEnvOverrides: {
      HOST: "127.0.0.1",
      PORT: String(proxy.port),
      [portEnvKey]: String(proxy.port),
      BASE: proxy.baseUrl,
      BASE_URL: proxy.baseUrl,
      [baseUrlEnvKey]: proxy.baseUrl,
      FASC_MANAGED_HOST: "127.0.0.1",
      FASC_MANAGED_PORT: String(proxy.port),
      FASC_MANAGED_BASE_URL: proxy.baseUrl,
      FASC_INSTANCE_ID: instanceId,
      FASC_CANDIDATE_FINGERPRINT: plan.candidateFingerprint,
    },
    getHitEvidence: () => {
      const stats = proxy.getStats();
      return {
        instanceId,
        candidateFingerprint: plan.candidateFingerprint,
        readyProbeVerified: true,
        observedRequestCount: stats.observedRequestCount,
        identityMismatchDetail: stats.identityMismatchDetail,
        serviceExitedEarly: !handle.isRunning(),
      };
    },
    stop,
  };
}

export async function startManagedCandidateService(
  plan: StartCandidateServicePlan,
  signal?: AbortSignal,
): Promise<Result<CandidateServiceLease, CandidateServiceError>> {
  const buildResult = await runCandidateBuildStep(plan, signal);
  if (!buildResult.ok) return buildResult;

  const startCwd = resolveWorktreeCwd(plan.worktreePath, plan.profile.start.cwdRelative);
  if (!startCwd.ok) return startCwd;

  const portResult = await allocateLoopbackPort(plan.profile.port);
  if (!portResult.ok) {
    return err({
      code: portResult.error.code === "PORT_IN_USE" ? "PORT_IN_USE" : "SERVICE_START_FAILED",
      message: portResult.error.message,
    });
  }
  const backendPort = portResult.value;
  const instanceId = `svc_${crypto.randomUUID().slice(0, 12)}`;
  const portEnvKey = plan.profile.portEnvKey ?? "PORT";

  const spawned = spawnManagedProcess({
    command: plan.profile.start.command,
    args: plan.profile.start.args,
    cwd: startCwd.value,
    envOverrides: {
      ...plan.dependencyEnvOverrides,
      HOST: "127.0.0.1",
      PORT: String(backendPort),
      [portEnvKey]: String(backendPort),
      FASC_INSTANCE_ID: instanceId,
      FASC_CANDIDATE_FINGERPRINT: plan.candidateFingerprint,
      FASC_MANAGED_HOST: "127.0.0.1",
      FASC_MANAGED_PORT: String(backendPort),
    },
    ...(plan.servicePassEnvKeys.length > 0 ? { extraAllowedEnvKeys: plan.servicePassEnvKeys } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!spawned.ok) {
    return err({
      code: "SERVICE_START_FAILED",
      message: `Failed to spawn managed candidate service [${spawned.error.code}]: ${spawned.error.message}`,
    });
  }

  const ready = await waitForVerifiedReadyProbe({
    handle: spawned.value,
    backendPort,
    instanceId,
    candidateFingerprint: plan.candidateFingerprint,
    readyProbe: plan.profile.readyProbe,
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!ready.ok) {
    await spawned.value.stop();
    return ready;
  }

  const proxyResult = await startLoopbackWitnessProxy({
    backendPort,
    expectedInstanceId: instanceId,
    expectedFingerprint: plan.candidateFingerprint,
    ...(plan.profile.readyProbe.identityHeaderInstanceId !== undefined
      ? { instanceIdHeader: plan.profile.readyProbe.identityHeaderInstanceId }
      : {}),
    ...(plan.profile.readyProbe.identityHeaderFingerprint !== undefined
      ? { fingerprintHeader: plan.profile.readyProbe.identityHeaderFingerprint }
      : {}),
  });
  if (!proxyResult.ok) {
    await spawned.value.stop();
    return err({ code: "SERVICE_START_FAILED", message: proxyResult.error.message });
  }
  return ok(createManagedServiceLease({ plan, instanceId, handle: spawned.value, proxy: proxyResult.value }));
}

export function createCandidateServicePortBindings() {
  return {
    startCandidateService: startManagedCandidateService,
    loadManagedServiceProfile: loadManagedServiceProfileFromWorkspace,
    computeCandidateFingerprint: computeCandidateWorktreeFingerprint,
    createCandidateDriftTracker: createWorktreeCandidateDriftTracker,
  };
}
