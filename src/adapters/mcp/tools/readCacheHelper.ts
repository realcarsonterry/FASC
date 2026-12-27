import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { deriveReadFingerprint } from "../readCache.js";
import type { ReadCacheKey } from "../readCache.js";
import type { McpToolContext } from "../types.js";

export interface CachedReadError {
  readonly code: string;
  readonly message: string;
}

export interface CachedReadResult<T> {
  readonly value: T;
  readonly cached: boolean;
}

export interface ExecuteCachedReadParams<T> {
  readonly workspacePath: string;
  readonly projectId?: string | undefined;
  readonly tsconfigPath: string | undefined;
  readonly scope: string;
  readonly bypassCache?: boolean;
  readonly signal: AbortSignal | undefined;
  readonly compute: () => Promise<Result<T, CachedReadError>>;
}

function createCancelledError(): CachedReadError {
  return {
    code: "REQUEST_CANCELLED",
    message: "Request was cancelled before completion.",
  };
}

function resolveCacheProjectKey(
  params: ExecuteCachedReadParams<unknown>,
  descriptor: { readonly projects: readonly { readonly projectId: string }[]; readonly tsconfigPath: string | null },
): string | null {
  if (params.projectId !== undefined) return params.projectId;
  if (params.tsconfigPath !== undefined) return params.tsconfigPath;
  if (descriptor.projects.length === 1 && descriptor.projects[0] !== undefined) {
    return descriptor.projects[0].projectId;
  }
  if (descriptor.projects.length >= 2 || params.scope === "discoverWorkspace") {
    return "__workspace__";
  }
  return descriptor.tsconfigPath;
}

export async function executeCachedRead<T>(
  ctx: McpToolContext,
  params: ExecuteCachedReadParams<T>,
): Promise<Result<CachedReadResult<T>, CachedReadError>> {
  const leaseResult = ctx.guard.acquireRead(params.signal);
  if (!leaseResult.ok) {
    return err(leaseResult.error);
  }
  const lease = leaseResult.value;

  try {
    const doctorInput =
      params.tsconfigPath !== undefined
        ? {
            targetPath: params.workspacePath,
            tsconfigPath: params.tsconfigPath,
            includeStackInventory: false,
          }
        : { targetPath: params.workspacePath, includeStackInventory: false };

    const doctor = await ctx.app.doctorWorkspace(doctorInput);
    if (lease.signal.aborted) {
      return err(createCancelledError());
    }
    if (!doctor.ok) {
      return err(doctor.error);
    }

    const { descriptor } = doctor.value;
    const fingerprint = deriveReadFingerprint(descriptor.revision, params.scope);
    let cacheKey: ReadCacheKey | null = null;
    const projectKey = resolveCacheProjectKey(params, descriptor);

    if (params.bypassCache === true || fingerprint === null) {
      ctx.readCache.recordBypass();
    } else if (projectKey !== null) {
      cacheKey = {
        workspaceKey: descriptor.workspaceId,
        revisionFingerprint: fingerprint,
        projectKey,
        scope: params.scope,
        ...(ctx.analysisContextFingerprint !== undefined
          ? { analysisContextFingerprint: ctx.analysisContextFingerprint }
          : {}),
      };
      const hit = ctx.readCache.get<T>(cacheKey);
      if (hit !== undefined) {
        return ok({ value: hit, cached: true });
      }
    }

    const computed = await params.compute();
    if (lease.signal.aborted) {
      return err(createCancelledError());
    }
    if (!computed.ok) {
      return err(computed.error);
    }

    if (cacheKey !== null) {
      ctx.readCache.set(cacheKey, computed.value);
    }
    return ok({ value: computed.value, cached: false });
  } finally {
    lease.release();
  }
}
