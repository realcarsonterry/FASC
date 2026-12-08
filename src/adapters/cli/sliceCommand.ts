import type { Command } from "commander";
import type { GetRefactorSliceWorkflowInput } from "../../workflows/inspect-symbols/index.js";
import { formatJson } from "./formatters.js";
import { sliceCommandArgsSchema } from "./schemas.js";
import type { SliceCommandArgs } from "./schemas.js";
import { formatSliceReportText } from "./sliceFormatter.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliIo } from "./types.js";

function parseSliceArgs(
  rawWorkspace: unknown,
  rawOptions: {
    readonly file?: unknown;
    readonly symbol?: unknown;
    readonly maxConsumers?: unknown;
    readonly project?: unknown;
    readonly tsconfig?: unknown;
    readonly json?: unknown;
  },
  io: CliIo,
): SliceCommandArgs | null {
  let parsedMax: number | undefined;
  if (rawOptions.maxConsumers !== undefined) {
    const num = Number(rawOptions.maxConsumers);
    if (!Number.isInteger(num)) {
      io.writeStderr("Error [INVALID_ARGUMENTS]: --max-consumers must be an integer.\n");
      return null;
    }
    parsedMax = num;
  }

  const parsed = sliceCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    file: rawOptions.file,
    symbol: rawOptions.symbol,
    maxConsumers: parsedMax,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

async function handleSlice(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: {
    readonly file?: string;
    readonly symbol?: string;
    readonly maxConsumers?: string;
    readonly project?: string;
    readonly tsconfig?: string;
    readonly json?: boolean;
  },
): Promise<number> {
  const args = parseSliceArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }

  const input: GetRefactorSliceWorkflowInput = {
    targetPath: args.workspace,
    file: args.file,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.symbol !== undefined ? { symbolId: args.symbol } : {}),
    ...(args.maxConsumers !== undefined ? { maxConsumers: args.maxConsumers } : {}),
  };

  const result = await app.getRefactorSlice(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatSliceReportText(result.value));
  return EXIT_OK;
}

export function registerSliceCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command("slice")
    .description("Extract a read-only surgical refactor slice for a TypeScript file (clusters, shared state, cycle break hints, consumers, tsconfig paths, related tests).")
    .argument("<workspace>", "Path to target TypeScript workspace")
    .requiredOption("--file <path>", "Workspace-relative POSIX path to target TypeScript file")
    .option("--symbol <id>", "Optional SymbolId within the target file to focus external consumers")
    .option("--max-consumers <n>", "Maximum external consumers to include (1..200, default 50)")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(
      async (
        workspace: string,
        options: {
          file?: string;
          symbol?: string;
          maxConsumers?: string;
          project?: string;
          tsconfig?: string;
          json?: boolean;
        },
      ) => {
        setExitCode(await handleSlice(app, io, workspace, options));
      },
    );
}
