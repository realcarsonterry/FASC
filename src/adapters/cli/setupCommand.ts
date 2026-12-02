import type { Command } from "commander";
import type { SetupClientInput } from "../../workflows/setup/index.js";
import { formatJson } from "./formatters.js";
import { setupCommandArgsSchema } from "./schemas.js";
import type { SetupCommandArgs } from "./schemas.js";
import { formatSetupReportText } from "./setupFormatter.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliIo } from "./types.js";

interface RawSetupOptions {
  readonly client?: readonly string[];
  readonly configPath?: unknown;
  readonly dryRun?: unknown;
  readonly overwriteExisting?: unknown;
  readonly json?: unknown;
}

function collectClientOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseSetupArgs(rawOptions: RawSetupOptions, io: CliIo): SetupCommandArgs | null {
  const parsed = setupCommandArgsSchema.safeParse({
    clients: rawOptions.client ?? [],
    configPath: rawOptions.configPath,
    dryRun: Boolean(rawOptions.dryRun),
    overwriteExisting: Boolean(rawOptions.overwriteExisting),
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

function handleSetup(app: CliApplication, io: CliIo, rawOptions: RawSetupOptions): number {
  const args = parseSetupArgs(rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }

  const input: SetupClientInput = {
    targets: args.clients.map((client) =>
      args.configPath !== undefined ? { client, configPath: args.configPath } : { client },
    ),
    dryRun: args.dryRun,
    overwriteExisting: args.overwriteExisting,
  };

  const report = app.setupClient(input);
  io.writeStdout(args.json ? formatJson(report) : formatSetupReportText(report));
  return report.overallStatus === "planned" || report.overallStatus === "succeeded"
    ? EXIT_OK
    : EXIT_OPERATIONAL_ERROR;
}

export function registerSetupCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command("setup")
    .description(
      "Safely register refact-mcp in a verified MCP client config (claude, cursor) with backup and atomic write.",
    )
    .requiredOption(
      "--client <name>",
      "Target MCP client name (verified: claude, cursor; repeatable for multi-target runs)",
      collectClientOption,
      [],
    )
    .option("--dry-run", "Preview planned config changes with zero file/directory/backup writes")
    .option("--config-path <path>", "Explicit path to a single client JSON config file")
    .option(
      "--overwrite-existing",
      "Explicitly overwrite an existing differing mcpServers[\"refact-mcp\"] entry",
    )
    .option("--json", "Output JSON report")
    .action((options: RawSetupOptions) => {
      setExitCode(handleSetup(app, io, options));
    });
}
