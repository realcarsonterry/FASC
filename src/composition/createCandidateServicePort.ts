import crypto from "node:crypto";
import path from "node:path";
import { collectManagedServiceReservedKeys } from "../modules/verification/public.js";
import { createWorkspaceBoundary } from "../platform/fs/workspaceBoundary.js";
import {
  allocateLoopbackPort,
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
  redactCandidateServiceMessage,
} from "./candidateFingerprintBindings.js";
import { waitForVerifiedReadyProbe } from "./candidateServiceReadiness.js";
import { loadManagedServiceProfileFromWorkspace } from "./managedServiceProfileLoader.js";

export {
  computeCandidateWorktreeFingerprint,
  createWorktreeCandidateDriftTracker,
  loadManagedServiceProfileFromWorkspace,
  readHostPassEnvValuesForRedaction,
};

const DEFAULT_BUILD_TIMEOUT_MS = 120_000;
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

function redactError(
  error: CandidateServiceError,
  plan: StartCandidateServicePlan,
): CandidateServiceError {
  const keys = [...plan.buildPassEnvKeys, ...plan.servicePassEnvKeys];
  return {
    code: error.code,
    message: redactCandidateServiceMessage(error.message, plan.worktreePath, keys),
  };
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
    return err(
      redactError(
        {
          code: "SERVICE_BUILD_FAILED",
          message: `Candidate build failed [${result.error.code}]: ${result.error.message}`,
        },
        plan,
      ),
    );
  }
  if (result.value.timedOut) {
    return err({ code: "SERVICE_BUILD_FAILED", message: `Candidate build timed out after ${String(result.value.durationMs)}ms.` });
  }
  if (result.value.aborted) {
    return err({ code: "SERVICE_BUILD_FAILED", message: `Candidate build was aborted after ${String(result.value.durationMs)}ms.` });
  }
  if (result.value.exitCode !== 0) {
    const rawLine = (result.value.stderr.trim() || result.value.stdout.trim()).split(/\r?\n/)[0] ?? "";
    const redactedLine = redactCandidateServiceMessage(
      rawLine,
      plan.worktreePath,
      [...plan.buildPassEnvKeys, ...plan.servicePassEnvKeys],
    ).slice(0, 200);
    const detail = redactedLine.length > 0 ? `: ${redactedLine}` : "";
    return err({
      code: "SERVICE_BUILD_FAILED",
      message: `Candidate build exited with code ${String(result.value.exitCode ?? "null")}${detail}`,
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

async function spawnAndVerifyCandidateBackend(params: {
  readonly plan: StartCandidateServicePlan;
  readonly startCwd: string;
  readonly backendPort: number;
  readonly instanceId: string;
  readonly signal?: AbortSignal;
}): Promise<Result<ManagedProcessHandle, CandidateServiceError>> {
  const { plan, startCwd, backendPort, instanceId, signal } = params;
  const portEnvKey = plan.profile.portEnvKey ?? "PORT";
  const spawned = spawnManagedProcess({
    command: plan.profile.start.command,
    args: plan.profile.start.args,
    cwd: startCwd,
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
    return err(
      redactError(
        {
          code: "SERVICE_START_FAILED",
          message: `Failed to spawn managed candidate service [${spawned.error.code}]: ${spawned.error.message}`,
        },
        plan,
      ),
    );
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
    return err(redactError(ready.error, plan));
  }
  return ok(spawned.value);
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
  const backendHandle = await spawnAndVerifyCandidateBackend({
    plan,
    startCwd: startCwd.value,
    backendPort,
    instanceId,
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!backendHandle.ok) return backendHandle;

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
    await backendHandle.value.stop();
    return err(redactError({ code: "SERVICE_START_FAILED", message: proxyResult.error.message }, plan));
  }
  return ok(
    createManagedServiceLease({ plan, instanceId, handle: backendHandle.value, proxy: proxyResult.value }),
  );
}

export function createCandidateServicePortBindings() {
  return {
    startCandidateService: startManagedCandidateService,
    loadManagedServiceProfile: loadManagedServiceProfileFromWorkspace,
    computeCandidateFingerprint: computeCandidateWorktreeFingerprint,
    createCandidateDriftTracker: createWorktreeCandidateDriftTracker,
    readPassEnvValuesForRedaction: readHostPassEnvValuesForRedaction,
  };
}
