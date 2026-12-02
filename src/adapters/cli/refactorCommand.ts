import type { Command } from "commander";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
  SafeRefactorTransformRequest,
  UnknownApprovalRecord,
} from "../../workflows/execute-safe-step/index.js";
import { formatJson } from "./formatters.js";
import { formatSafeRefactorOutcomeText } from "./refactorFormatter.js";
import type { CliApplication, CliIo } from "./types.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import {
  refactorMoveCommandArgsSchema,
  refactorRenameCommandArgsSchema,
  unknownApprovalRecordSchema,
} from "./schemas.js";
import type {
  RefactorMoveCommandArgs,
  RefactorRenameCommandArgs,
} from "./schemas.js";

interface RawSharedRefactorOptions {
  readonly symbol?: unknown;
  readonly tsconfig?: unknown;
  readonly dryRun?: unknown;
  readonly allowExec?: unknown;
  readonly expectedRevision?: unknown;
  readonly commitMessage?: unknown;
  readonly approveUnknown?: readonly string[];
  readonly json?: unknown;
}

interface RawRefactorMoveOptions extends RawSharedRefactorOptions {
  readonly to?: unknown;
  readonly reexport?: unknown;
}

interface RawRefactorRenameOptions extends RawSharedRefactorOptions {
  readonly newName?: unknown;
}

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseApprovals(
  rawJsonList: readonly string[],
  io: CliIo,
): readonly UnknownApprovalRecord[] | null {
  const parsedList: UnknownApprovalRecord[] = [];
  for (const rawJson of rawJsonList) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(rawJson);
    } catch {
      io.writeStderr("Error [INVALID_ARGUMENTS]: --approve-unknown must be valid JSON.\n");
      return null;
    }

    const validated = unknownApprovalRecordSchema.safeParse(decoded);
    if (!validated.success) {
      const msg = validated.error.issues.map((issue) => issue.message).join("; ");
      io.writeStderr(`Error [INVALID_ARGUMENTS]: Invalid --approve-unknown record: ${msg}\n`);
      return null;
    }

    const data = validated.data;
    parsedList.push({
      unknownId: data.unknownId,
      sourceFingerprint: data.sourceFingerprint,
      scope: data.scope,
      approvedBy: data.approvedBy,
      reason: data.reason,
      ...(data.approvedAt !== undefined ? { approvedAt: data.approvedAt } : {}),
    });
  }
  return parsedList;
}

function parseMoveArgs(
  rawWorkspace: unknown,
  rawOptions: RawRefactorMoveOptions,
  io: CliIo,
): RefactorMoveCommandArgs | null {
  const parsed = refactorMoveCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    symbol: rawOptions.symbol,
    to: rawOptions.to,
    tsconfig: rawOptions.tsconfig,
    dryRun: Boolean(rawOptions.dryRun),
    preserveReExport: rawOptions.reexport !== false,
    allowExec: Boolean(rawOptions.allowExec),
    expectedRevision: rawOptions.expectedRevision,
    commitMessage: rawOptions.commitMessage,
    approveUnknown: rawOptions.approveUnknown ?? [],
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

function parseRenameArgs(
  rawWorkspace: unknown,
  rawOptions: RawRefactorRenameOptions,
  io: CliIo,
): RefactorRenameCommandArgs | null {
  const parsed = refactorRenameCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    symbol: rawOptions.symbol,
    newName: rawOptions.newName,
    tsconfig: rawOptions.tsconfig,
    dryRun: Boolean(rawOptions.dryRun),
    allowExec: Boolean(rawOptions.allowExec),
    expectedRevision: rawOptions.expectedRevision,
    commitMessage: rawOptions.commitMessage,
    approveUnknown: rawOptions.approveUnknown ?? [],
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

function mapOutcomeExitCode(outcome: SafeRefactorOutcome): number {
  if (
    outcome.status === "dry_run_ready" ||
    outcome.status === "committed" ||
    outcome.status === "committed_with_cleanup_warning"
  ) {
    return EXIT_OK;
  }
  return EXIT_OPERATIONAL_ERROR;
}

async function runSafeRefactorStep(
  app: CliApplication,
  io: CliIo,
  commonArgs: {
    readonly workspace: string;
    readonly tsconfig: string | undefined;
    readonly dryRun: boolean;
    readonly allowExec: boolean;
    readonly expectedRevision: string | undefined;
    readonly commitMessage: string | undefined;
    readonly approveUnknown: readonly string[];
    readonly json: boolean;
  },
  transform: SafeRefactorTransformRequest,
): Promise<number> {
  const approvals = parseApprovals(commonArgs.approveUnknown, io);
  if (approvals === null) {
    return EXIT_USAGE_ERROR;
  }

  const input: ExecuteSafeRefactorStepInput = {
    targetPath: commonArgs.workspace,
    transform,
    dryRun: commonArgs.dryRun,
    ...(commonArgs.tsconfig !== undefined ? { tsconfigPath: commonArgs.tsconfig } : {}),
    ...(commonArgs.expectedRevision !== undefined
      ? { expectedRevision: commonArgs.expectedRevision }
      : {}),
    ...(commonArgs.commitMessage !== undefined
      ? { commitMessage: commonArgs.commitMessage }
      : {}),
    ...(approvals.length > 0 ? { approvals } : {}),
    ...(commonArgs.allowExec
      ? {
          executionAuthorization: {
            granted: true as const,
            scope: "project_test_execution" as const,
            grantedBy: "cli:--allow-exec",
            reason: "Explicitly authorized via CLI --allow-exec flag.",
          },
        }
      : {}),
  };

  const outcome = await app.executeSafeRefactorStep(input);
  io.writeStdout(commonArgs.json ? formatJson(outcome) : formatSafeRefactorOutcomeText(outcome));
  return mapOutcomeExitCode(outcome);
}

async function handleRefactorMove(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: RawRefactorMoveOptions,
): Promise<number> {
  const args = parseMoveArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }
  return runSafeRefactorStep(
    app,
    io,
    {
      workspace: args.workspace,
      tsconfig: args.tsconfig,
      dryRun: args.dryRun,
      allowExec: args.allowExec,
      expectedRevision: args.expectedRevision,
      commitMessage: args.commitMessage,
      approveUnknown: args.approveUnknown,
      json: args.json,
    },
    {
      kind: "moveSymbol",
      symbolId: args.symbol,
      targetFile: args.to,
      preserveReExport: args.preserveReExport,
    },
  );
}

async function handleRefactorRename(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: RawRefactorRenameOptions,
): Promise<number> {
  const args = parseRenameArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }
  return runSafeRefactorStep(
    app,
    io,
    {
      workspace: args.workspace,
      tsconfig: args.tsconfig,
      dryRun: args.dryRun,
      allowExec: args.allowExec,
      expectedRevision: args.expectedRevision,
      commitMessage: args.commitMessage,
      approveUnknown: args.approveUnknown,
      json: args.json,
    },
    {
      kind: "renameSymbol",
      symbolId: args.symbol,
      newName: args.newName,
    },
  );
}

function attachSharedRefactorOptions(command: Command): Command {
  return command
    .argument("<workspace>", "Path to target TypeScript workspace")
    .requiredOption("--symbol <symbolId>", "Stable SymbolId to refactor")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--dry-run", "Preview plan and blocking unknown checks without writing files or touching Git")
    .option("--allow-exec", "Explicitly authorize executing the workspace package.json test script")
    .option("--expected-revision <sha>", "Require workspace revision to match this exact fingerprint/SHA")
    .option("--commit-message <message>", "Custom Git commit message for the merged transaction")
    .option("--approve-unknown <json>", "Fingerprint-bound JSON approval record for a blocking unknown", collectOption, [])
    .option("--json", "Output JSON outcome");
}

export function registerRefactorCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const refactor = program
    .command("refactor")
    .description("Run conservative, rollback-safe micro-refactoring transactions.");

  attachSharedRefactorOptions(
    refactor
      .command("move")
      .description("Safely move a supported top-level TypeScript symbol inside a Git worktree transaction.")
      .requiredOption("--to <targetFile>", "Workspace-relative target TypeScript file path")
      .option("--no-reexport", "Do not leave a compatibility re-export in the source file"),
  ).action(async (workspace: string, options: RawRefactorMoveOptions) => {
    setExitCode(await handleRefactorMove(app, io, workspace, options));
  });

  attachSharedRefactorOptions(
    refactor
      .command("rename")
      .description("Safely rename a supported top-level TypeScript symbol inside a Git worktree transaction.")
      .requiredOption("--new-name <newName>", "New TypeScript identifier for the symbol"),
  ).action(async (workspace: string, options: RawRefactorRenameOptions) => {
    setExitCode(await handleRefactorRename(app, io, workspace, options));
  });
}
