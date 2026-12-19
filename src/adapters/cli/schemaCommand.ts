import type { Command } from "commander";
import {
  formatPatchContractHelp,
  getPatchContractExample,
  getPatchContractSchemaDocument,
} from "../contracts/public.js";
import { formatJson } from "./formatters.js";
import type { CliIo } from "./types.js";
import { EXIT_OK } from "./types.js";

interface SchemaPatchOptions {
  readonly example?: unknown;
  readonly describe?: unknown;
}

/**
 * Discovery surface for the shared patch contract.
 *
 * Every rendering printed here is derived from the same schema objects the real parser
 * uses, so a client that never reads source can discover the accepted shape, obtain a
 * ready-to-edit example, and reach a dry-run without guessing field names.
 */
export function registerSchemaCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const schemaCommand = program
    .command("schema")
    .description("Print machine-readable fasc input contracts derived from the real parsers.");

  schemaCommand
    .command("patch")
    .description("Print the shared CLI/MCP patch contract (JSON Schema by default).")
    .option("--example", "Print a ready-to-edit example patch document instead of the JSON Schema.")
    .option("--describe", "Print human-readable operation help derived from the same contract.")
    .action((options: SchemaPatchOptions) => {
      if (options.describe === true) {
        io.writeStdout(formatPatchContractHelp());
      } else if (options.example === true) {
        io.writeStdout(formatJson(getPatchContractExample()));
      } else {
        io.writeStdout(formatJson(getPatchContractSchemaDocument()));
      }
      setExitCode(EXIT_OK);
    });
}
