import { Command, CommanderError } from "commander";
import { registerAnalysisCommands } from "./analysisCommands.js";
import { registerAssessCommand } from "./assessCommand.js";
import { registerMaintenanceCommands } from "./maintenanceCommands.js";
import { registerPatchFingerprintCommand } from "./patchFingerprintCommand.js";
import { registerRefactorCommand } from "./refactorCommand.js";
import { registerSchemaCommand } from "./schemaCommand.js";
import { registerSetupCommand } from "./setupCommand.js";
import { registerSliceCommand } from "./sliceCommand.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliCommandHooks, CliIo } from "./types.js";

export { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
export type { CliApplication, CliCommandHooks, CliIo } from "./types.js";

const DEFAULT_IO: CliIo = {
  writeStdout: (text: string) => {
    process.stdout.write(text);
  },
  writeStderr: (text: string) => {
    process.stderr.write(text);
  },
};

function registerServeCommand(
  program: Command,
  io: CliIo,
  hooks: CliCommandHooks,
  setExitCode: (code: number) => void,
): void {
  program
    .command("serve")
    .description("Start the MCP stdio server (stdout reserved exclusively for JSON-RPC frames).")
    .action(async () => {
      if (hooks.serveMcp === undefined) {
        io.writeStderr("Error [MCP_UNAVAILABLE]: MCP server entrypoint is not configured.\n");
        setExitCode(EXIT_OPERATIONAL_ERROR);
        return;
      }
      setExitCode(await hooks.serveMcp());
    });
}

const FALLBACK_CLI_VERSION = "0.0.0-unconfigured";

function createProgram(
  app: CliApplication,
  io: CliIo,
  hooks: CliCommandHooks,
  setExitCode: (code: number) => void,
): Command {
  const program = new Command();
  program
    .name("fasc")
    .description(
      "Read-only architecture analysis and conservative rollback-safe micro-refactoring control plane for TypeScript, Python, and Go.",
    )
    .version(app.productVersion ?? FALLBACK_CLI_VERSION)
    .exitOverride()
    .configureOutput({
      writeOut: (str: string) => io.writeStdout(str),
      writeErr: (str: string) => io.writeStderr(str),
    });

  registerAnalysisCommands(program, app, io, setExitCode);
  registerAssessCommand(program, app, io, setExitCode);
  registerSliceCommand(program, app, io, setExitCode);
  registerRefactorCommand(program, app, io, setExitCode);
  registerMaintenanceCommands(program, app, io, setExitCode);
  registerSetupCommand(program, app, io, setExitCode);
  registerSchemaCommand(program, io, setExitCode);
  registerPatchFingerprintCommand(program, app, io, setExitCode);
  registerServeCommand(program, io, hooks, setExitCode);

  return program;
}

export async function runCli(
  argv: readonly string[],
  app: CliApplication,
  io: CliIo = DEFAULT_IO,
  hooks: CliCommandHooks = {},
): Promise<number> {
  let exitCode = EXIT_OK;
  const program = createProgram(app, io, hooks, (code) => {
    exitCode = code;
  });

  try {
    await program.parseAsync([...argv]);
    return exitCode;
  } catch (error: unknown) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) {
        return EXIT_OK;
      }
      return EXIT_USAGE_ERROR;
    }
    const message = error instanceof Error ? error.message : "Unexpected CLI failure.";
    io.writeStderr(`Error [UNEXPECTED_ERROR]: ${message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }
}
