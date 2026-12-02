#!/usr/bin/env node
import { EXIT_OPERATIONAL_ERROR, runCli } from "../adapters/cli/runCli.js";
import { createApplication } from "./createApplication.js";

async function main(): Promise<void> {
  const app = createApplication();
  const exitCode = await runCli(process.argv, app);
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Fatal CLI error.";
  process.stderr.write(`Error [FATAL]: ${message}\n`);
  process.exitCode = EXIT_OPERATIONAL_ERROR;
});
