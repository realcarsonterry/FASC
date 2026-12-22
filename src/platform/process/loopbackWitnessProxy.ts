import http from "node:http";
import net from "node:net";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

const LOOPBACK_HOST = "127.0.0.1";
const MAX_PROBE_BODY_BYTES = 64 * 1024;

export interface LoopbackPortError {
  readonly code: "PORT_IN_USE" | "PORT_ALLOCATION_FAILED";
  readonly message: string;
}

export interface LoopbackProbeResponse {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface LoopbackWitnessStats {
  readonly observedRequestCount: number;
  readonly identityMismatchDetail: string | null;
}

export interface LoopbackWitnessProxyHandle {
  readonly port: number;
  readonly baseUrl: string;
  getStats(): LoopbackWitnessStats;
  stop(): Promise<void>;
}

function extractErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export function allocateLoopbackPort(
  preferredPort?: number,
): Promise<Result<number, LoopbackPortError>> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (error: unknown) => {
      const code = extractErrorCode(error);
      if (code === "EADDRINUSE") {
        resolve(
          err({
            code: "PORT_IN_USE",
            message: `Requested loopback port ${String(preferredPort)} on ${LOOPBACK_HOST} is already in use; refusing to connect to an existing service.`,
          }),
        );
        return;
      }
      resolve(
        err({
          code: "PORT_ALLOCATION_FAILED",
          message: `Failed to allocate loopback port on ${LOOPBACK_HOST}: ${code ?? "UNKNOWN"}.`,
        }),
      );
    });
    server.listen(preferredPort ?? 0, LOOPBACK_HOST, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      server.close(() => {
        if (port <= 0) {
          resolve(
            err({
              code: "PORT_ALLOCATION_FAILED",
              message: "Loopback port allocation returned an invalid port.",
            }),
          );
          return;
        }
        resolve(ok(port));
      });
    });
  });
}

function normalizeHeaders(raw: http.IncomingHttpHeaders): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      result[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      result[key.toLowerCase()] = value.join(", ");
    }
  }
  return result;
}

export function probeLoopbackHttp(params: {
  readonly port: number;
  readonly path: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}): Promise<Result<LoopbackProbeResponse, { readonly code: string; readonly message: string }>> {
  return new Promise((resolve) => {
    if (params.signal?.aborted) {
      resolve(err({ code: "PROBE_ABORTED", message: "Loopback HTTP probe aborted." }));
      return;
    }
    let settled = false;
    const finish = (
      result: Result<LoopbackProbeResponse, { readonly code: string; readonly message: string }>,
    ): void => {
      if (settled) return;
      settled = true;
      params.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const req = http.request(
      {
        hostname: LOOPBACK_HOST,
        port: params.port,
        path: params.path,
        method: "GET",
        timeout: params.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let collected = 0;
        res.on("data", (chunk: Buffer) => {
          const remaining = MAX_PROBE_BODY_BYTES - collected;
          if (remaining > 0) {
            chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
            collected += Math.min(chunk.length, remaining);
          }
        });
        res.on("end", () => {
          finish(
            ok({
              statusCode: res.statusCode ?? 0,
              headers: normalizeHeaders(res.headers),
              body: Buffer.concat(chunks, collected).toString("utf8"),
            }),
          );
        });
        res.on("error", (error: Error) => {
          finish(err({ code: "PROBE_READ_ERROR", message: error.message }));
        });
      },
    );

    const onAbort = (): void => {
      req.destroy();
      finish(err({ code: "PROBE_ABORTED", message: "Loopback HTTP probe aborted." }));
    };
    params.signal?.addEventListener("abort", onAbort, { once: true });

    req.on("timeout", () => {
      req.destroy();
      finish(err({ code: "PROBE_TIMEOUT", message: "Loopback HTTP probe timed out." }));
    });
    req.on("error", (error: Error) => {
      finish(err({ code: extractErrorCode(error) ?? "PROBE_ERROR", message: error.message }));
    });
    req.end();
  });
}

function checkResponseIdentityMismatch(
  headers: http.IncomingHttpHeaders,
  options: {
    readonly expectedInstanceId: string;
    readonly expectedFingerprint: string;
    readonly instanceIdHeader: string;
    readonly fingerprintHeader: string;
  },
): string | null {
  const normalized = normalizeHeaders(headers);
  const actualInstance = normalized[options.instanceIdHeader.toLowerCase()];
  if (actualInstance !== undefined && actualInstance !== options.expectedInstanceId) {
    return `Proxied response instanceId '${actualInstance}' did not match expected '${options.expectedInstanceId}'.`;
  }
  const actualFingerprint = normalized[options.fingerprintHeader.toLowerCase()];
  if (actualFingerprint !== undefined && actualFingerprint !== options.expectedFingerprint) {
    return `Proxied response candidateFingerprint '${actualFingerprint}' did not match expected '${options.expectedFingerprint}'.`;
  }
  return null;
}

function createWitnessRequestHandler(
  options: {
    readonly backendPort: number;
    readonly expectedInstanceId: string;
    readonly expectedFingerprint: string;
    readonly instanceIdHeader: string;
    readonly fingerprintHeader: string;
  },
  state: { observedRequestCount: number; identityMismatchDetail: string | null },
): http.RequestListener {
  return (clientReq, clientRes) => {
    const proxyReq = http.request(
      {
        hostname: LOOPBACK_HOST,
        port: options.backendPort,
        path: clientReq.url ?? "/",
        method: clientReq.method ?? "GET",
        headers: {
          ...clientReq.headers,
          host: `${LOOPBACK_HOST}:${String(options.backendPort)}`,
        },
      },
      (proxyRes) => {
        state.observedRequestCount += 1;
        const mismatch = checkResponseIdentityMismatch(proxyRes.headers, options);
        if (mismatch !== null && state.identityMismatchDetail === null) {
          state.identityMismatchDetail = mismatch;
        }
        clientRes.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(clientRes);
      },
    );
    proxyReq.on("error", () => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(502, { "content-type": "text/plain" });
      }
      clientRes.end("Managed candidate backend unreachable.");
    });
    clientReq.pipe(proxyReq);
  };
}

function createIdempotentServerStop(server: http.Server): () => Promise<void> {
  let stopPromise: Promise<void> | null = null;
  return () => {
    if (stopPromise === null) {
      stopPromise = new Promise((resolve) => {
        if (typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
        server.close(() => resolve());
      });
    }
    return stopPromise;
  };
}

export function startLoopbackWitnessProxy(options: {
  readonly backendPort: number;
  readonly expectedInstanceId: string;
  readonly expectedFingerprint: string;
  readonly instanceIdHeader?: string;
  readonly fingerprintHeader?: string;
}): Promise<Result<LoopbackWitnessProxyHandle, LoopbackPortError>> {
  const state: { observedRequestCount: number; identityMismatchDetail: string | null } = {
    observedRequestCount: 0,
    identityMismatchDetail: null,
  };
  const server = http.createServer(
    createWitnessRequestHandler(
      {
        backendPort: options.backendPort,
        expectedInstanceId: options.expectedInstanceId,
        expectedFingerprint: options.expectedFingerprint,
        instanceIdHeader: options.instanceIdHeader ?? "x-fasc-instance-id",
        fingerprintHeader: options.fingerprintHeader ?? "x-fasc-candidate-fingerprint",
      },
      state,
    ),
  );
  const stop = createIdempotentServerStop(server);

  return new Promise((resolve) => {
    server.once("error", (error: unknown) => {
      resolve(
        err({
          code: "PORT_ALLOCATION_FAILED",
          message: `Failed to start loopback witness proxy: ${extractErrorCode(error) ?? "UNKNOWN"}.`,
        }),
      );
    });
    server.listen(0, LOOPBACK_HOST, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      if (port <= 0) {
        void stop().then(() =>
          resolve(
            err({
              code: "PORT_ALLOCATION_FAILED",
              message: "Loopback witness proxy failed to bind an ephemeral port.",
            }),
          ),
        );
        return;
      }
      resolve(
        ok({
          port,
          baseUrl: `http://${LOOPBACK_HOST}:${String(port)}`,
          getStats: () => ({ ...state }),
          stop,
        }),
      );
    });
  });
}
