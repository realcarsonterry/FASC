import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  createWorkspaceConcurrencyGuard,
  DEFAULT_MAX_CONCURRENT_OPERATIONS,
} from "./concurrencyGuard.js";
import type { WorkspaceConcurrencyGuard } from "./concurrencyGuard.js";
import { createMcpReadCache, DEFAULT_READ_CACHE_MAX_ENTRIES } from "./readCache.js";
import type { McpReadCache } from "./readCache.js";
import { createStderrLogger } from "./responseFormatter.js";
import { registerAssessTool } from "./tools/assessTool.js";
import { registerMaintenanceTools } from "./tools/maintenanceTools.js";
import { registerPatchContractTools } from "./tools/patchContractTools.js";
import { registerPatchTool } from "./tools/patchTool.js";
import { registerPlanAndEvidenceTools } from "./tools/planAndEvidenceTools.js";
import { registerRefactorTool } from "./tools/refactorTool.js";
import { registerSymbolTools } from "./tools/symbolTools.js";
import { registerWorkspaceTools } from "./tools/workspaceTools.js";
import type { McpApplication, McpLogger, McpServerOptions, McpToolContext } from "./types.js";

const DEFAULT_SERVER_NAME = "fasc";
const FALLBACK_SERVER_VERSION = "0.0.0-unconfigured";
const DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS = 5_000;

export interface McpServerHandle {
  readonly server: McpServer;
  readonly readCache: McpReadCache;
  readonly guard: WorkspaceConcurrencyGuard;
  connect(transport: Transport): Promise<void>;
  shutdown(): Promise<void>;
}

function createToolContext(
  app: McpApplication,
  readCache: McpReadCache,
  guard: WorkspaceConcurrencyGuard,
  logger: McpLogger,
  analysisContextFingerprint: string | undefined,
): McpToolContext {
  return {
    app,
    readCache,
    guard,
    logger,
    ...(analysisContextFingerprint !== undefined ? { analysisContextFingerprint } : {}),
  };
}

function resolveServerIdentity(
  app: McpApplication,
  options?: McpServerOptions,
): { readonly name: string; readonly version: string } {
  return {
    name: options?.serverName ?? DEFAULT_SERVER_NAME,
    version: options?.serverVersion ?? app.productVersion ?? FALLBACK_SERVER_VERSION,
  };
}

export function createMcpServerInstance(
  app: McpApplication,
  options?: McpServerOptions,
): McpServerHandle {
  const logger = options?.logger ?? createStderrLogger();
  const readCache = createMcpReadCache(options?.maxCacheEntries ?? DEFAULT_READ_CACHE_MAX_ENTRIES);
  const guard = createWorkspaceConcurrencyGuard(
    options?.maxConcurrentOperations ?? DEFAULT_MAX_CONCURRENT_OPERATIONS,
  );
  const drainTimeoutMs = options?.shutdownDrainTimeoutMs ?? DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS;

  const server = new McpServer(resolveServerIdentity(app, options), {
    capabilities: {
      tools: {},
    },
    instructions:
      "Read-only architecture analysis and conservative rollback-safe micro-refactoring control plane for TypeScript, Python, and Go. Inspect workspace and symbols before applying safe refactor steps. Target project test execution is disabled by default unless explicitly authorized.",
  });

  const analysisContextFingerprint =
    options?.analysisContextFingerprint ?? app.analysisContextFingerprint;
  const ctx = createToolContext(app, readCache, guard, logger, analysisContextFingerprint);

  registerWorkspaceTools(server, ctx);
  registerAssessTool(server, ctx);
  registerSymbolTools(server, ctx);
  registerPlanAndEvidenceTools(server, ctx);
  registerRefactorTool(server, ctx);
  registerPatchTool(server, ctx);
  registerPatchContractTools(server, ctx);
  registerMaintenanceTools(server, ctx);

  let shutdownPromise: Promise<void> | null = null;

  const shutdown = async (): Promise<void> => {
    if (shutdownPromise !== null) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      guard.beginShutdown();
      const drained = await guard.waitForDrain(drainTimeoutMs);
      if (!drained) {
        logger.warn("MCP server shutdown drain timeout reached; proceeding with resource cleanup.");
      }
      readCache.clear();
      try {
        await server.close();
      } catch (closeError: unknown) {
        const message = closeError instanceof Error ? closeError.message : "Unknown close error.";
        logger.warn(`MCP server close warning: ${message}`);
      }
    })();

    return shutdownPromise;
  };

  return {
    server,
    readCache,
    guard,
    async connect(transport: Transport): Promise<void> {
      await server.connect(transport);
    },
    shutdown,
  };
}

export async function startMcpStdioServer(
  app: McpApplication,
  options?: McpServerOptions,
): Promise<number> {
  const logger = options?.logger ?? createStderrLogger();
  const handle = createMcpServerInstance(app, { ...options, logger });
  const transport = new StdioServerTransport();

  return new Promise<number>((resolve, reject) => {
    let settled = false;
    let shuttingDown = false;

    const cleanupListeners = (): void => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      process.stdin.off("end", onStdinEnd);
      process.stdin.off("close", onStdinClose);
    };

    const finish = (code: number): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupListeners();
      resolve(code);
    };

    const triggerShutdown = (reason: string): void => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      logger.info(`Shutting down MCP stdio server (${reason}).`);
      void handle.shutdown().finally(() => {
        finish(0);
      });
    };

    const onSignal = (signal: NodeJS.Signals): void => {
      triggerShutdown(`signal:${signal}`);
    };
    const onStdinEnd = (): void => {
      triggerShutdown("stdin_end");
    };
    const onStdinClose = (): void => {
      triggerShutdown("stdin_close");
    };

    transport.onclose = () => {
      triggerShutdown("transport_closed");
    };
    transport.onerror = (error: Error) => {
      logger.error(`MCP stdio transport error: ${error.message}`);
    };

    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    process.stdin.once("end", onStdinEnd);
    process.stdin.once("close", onStdinClose);

    handle.connect(transport).then(
      () => {
        logger.info("MCP stdio server ready.");
      },
      (error: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupListeners();
        void handle.shutdown().finally(() => {
          reject(error);
        });
      },
    );
  });
}
