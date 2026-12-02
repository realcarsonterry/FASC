import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { deriveRevisionFingerprint } from "../readCache.js";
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
  readonly tsconfigPath: string | undefined;
  readonly scope: string;
  readonly signal: AbortSignal | undefined;
  readonly compute: () => Promise<Result<T, CachedReadError>>;
}

function createCancelledError(): CachedReadError {
  return {
    code: "REQUEST_CANCELLED",
    message: "Request was cancelled before completion.",
  };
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
        ? { targetPath: params.workspacePath, tsconfigPath: params.tsconfigPath }
        : { targetPath: params.workspacePath };

    const doctor = await ctx.app.doctorWorkspace(doctorInput);
    if (lease.signal.aborted) {
      return err(createCancelledError());
    }
    if (!doctor.ok) {
      return err(doctor.error);
    }

    const { descriptor } = doctor.value;
    const fingerprint = deriveRevisionFingerprint(descriptor.revision);
    let cacheKey: ReadCacheKey | null = null;

    if (fingerprint === null) {
      ctx.readCache.recordBypass();
    } else if (descriptor.tsconfigPath !== null) {
      cacheKey = {
        workspaceKey: descriptor.workspaceId,
        revisionFingerprint: fingerprint,
        tsconfigPath: descriptor.tsconfigPath,
        scope: params.scope,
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
