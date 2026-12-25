#!/usr/bin/env node
import { EXIT_OPERATIONAL_ERROR, runCli } from "../adapters/cli/runCli.js";
import { createApplication, withOwnedApplication } from "./createApplication.js";

async function main(): Promise<void> {
  const exitCode = await withOwnedApplication(
    () => createApplication(),
    (app) =>
      runCli(process.argv, app, undefined, {
        serveMcp: async () => {
          const { startMcpStdioServer } = await import("../adapters/mcp/index.js");
          return startMcpStdioServer(app, { serverVersion: app.productVersion });
        },
      }),
    (disposeError) => {
      const detail = disposeError instanceof Error ? disposeError.message : "Unknown dispose error.";
      process.stderr.write(`Warning [DISPOSE]: Application dispose failed: ${detail}\n`);
    },
  );
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Fatal CLI error.";
  process.stderr.write(`Error [FATAL]: ${message}\n`);
  process.exitCode = EXIT_OPERATIONAL_ERROR;
});
