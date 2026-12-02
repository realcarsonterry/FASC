#!/usr/bin/env node
import { createStderrLogger, startMcpStdioServer } from "../adapters/mcp/index.js";
import { createApplication } from "./createApplication.js";

async function main(): Promise<void> {
  const app = createApplication();
  const exitCode = await startMcpStdioServer(app);
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  const logger = createStderrLogger();
  const message = error instanceof Error ? error.message : "Fatal MCP server error.";
  logger.error(message);
  process.exitCode = 1;
});
