#!/usr/bin/env node
import { createStderrLogger, startMcpStdioServer } from "../adapters/mcp/index.js";
import { createApplication, withOwnedApplication } from "./createApplication.js";

async function main(): Promise<void> {
  const logger = createStderrLogger();
  const exitCode = await withOwnedApplication(
    () => createApplication(),
    (app) => startMcpStdioServer(app, { serverVersion: app.productVersion }),
    (disposeError) => {
      const detail = disposeError instanceof Error ? disposeError.message : "Unknown dispose error.";
      logger.warn(`Application dispose failed: ${detail}`);
    },
  );
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  const logger = createStderrLogger();
  const message = error instanceof Error ? error.message : "Fatal MCP server error.";
  logger.error(message);
  process.exitCode = 1;
});
