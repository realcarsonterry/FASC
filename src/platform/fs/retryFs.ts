export const TRANSIENT_FS_ERROR_CODES: ReadonlySet<string> = new Set([
  "EBUSY",
  "EPERM",
  "ENOTEMPTY",
  "EMFILE",
]);

export const DEFAULT_FS_RETRY_DELAYS_MS: readonly number[] = [50, 100, 250, 500, 1000];

export type RetrySleepFn = (delayMs: number, signal?: AbortSignal) => Promise<void>;

export interface RetryFsOptions {
  readonly delaysMs?: readonly number[];
  readonly signal?: AbortSignal;
  readonly sleep?: RetrySleepFn;
  readonly shouldRetry?: (error: unknown) => boolean;
}

export function getFsErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export function isTransientFsError(error: unknown): boolean {
  const code = getFsErrorCode(error);
  return code !== undefined && TRANSIENT_FS_ERROR_CODES.has(code);
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const abortError = new Error("Filesystem retry operation was aborted.");
  abortError.name = "AbortError";
  return abortError;
}

export function defaultRetrySleep(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError(signal as AbortSignal));
    };
    // Do NOT unref this retry timer: retryFsAsync actively awaits it (e.g. during post-commit
    // worktree cleanup while the lock heartbeat is unref'd). Unreffing lets Node exit(0)
    // prematurely with empty stdout and an unreleased write lock before retries complete.
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function retryFsAsync<T>(
  operation: () => Promise<T> | T,
  options?: RetryFsOptions,
): Promise<T> {
  const delays = options?.delaysMs ?? DEFAULT_FS_RETRY_DELAYS_MS;
  const sleepFn = options?.sleep ?? defaultRetrySleep;
  const shouldRetry = options?.shouldRetry ?? isTransientFsError;
  const signal = options?.signal;

  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted === true) {
      throw createAbortError(signal);
    }
    try {
      return await operation();
    } catch (error: unknown) {
      const delayMs = delays[attempt];
      if (delayMs === undefined || !shouldRetry(error)) {
        throw error;
      }
      await sleepFn(delayMs, signal);
    }
  }
}
