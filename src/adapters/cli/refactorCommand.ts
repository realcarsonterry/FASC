import type { Command } from "commander";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
  UnknownApprovalRecord,
} from "../../workflows/execute-safe-step/index.js";
import { formatJson } from "./formatters.js";
import { formatSafeRefactorOutcomeText } from "./refactorFormatter.js";
import type { CliApplication, CliIo } from "./types.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import {
  refactorMoveCommandArgsSchema,
  unknownApprovalRecordSchema,
} from "./schemas.js";
import type { RefactorMoveCommandArgs } from "./schemas.js";

interface RawRefactorMoveOptions {
  readonly symbol?: unknown;
  readonly to?: unknown;
  readonly tsconfig?: unknown;
  readonly dryRun?: unknown;
  readonly reexport?: unknown;
  readonly allowExec?: unknown;
  readonly expectedRevision?: unknown;
  readonly commitMessage?: unknown;
  readonly approveUnknown?: readonly string[];
  readonly json?: unknown;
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
  const approvals = parseApprovals(args.approveUnknown, io);
  if (approvals === null) {
    return EXIT_USAGE_ERROR;
  }

  const input: ExecuteSafeRefactorStepInput = {
    targetPath: args.workspace,
    transform: {
      kind: "moveSymbol",
      symbolId: args.symbol,
      targetFile: args.to,
      preserveReExport: args.preserveReExport,
    },
    dryRun: args.dryRun,
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
    ...(args.commitMessage !== undefined ? { commitMessage: args.commitMessage } : {}),
    ...(approvals.length > 0 ? { approvals } : {}),
    ...(args.allowExec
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
  io.writeStdout(args.json ? formatJson(outcome) : formatSafeRefactorOutcomeText(outcome));
  return mapOutcomeExitCode(outcome);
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

  refactor
    .command("move")
    .description("Safely move a supported top-level TypeScript symbol inside a Git worktree transaction.")
    .argument("<workspace>", "Path to target TypeScript workspace")
    .requiredOption("--symbol <symbolId>", "Stable SymbolId to move")
    .requiredOption("--to <targetFile>", "Workspace-relative target TypeScript file path")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--dry-run", "Preview plan and blocking unknown checks without writing files or touching Git")
    .option("--no-reexport", "Do not leave a compatibility re-export in the source file")
    .option("--allow-exec", "Explicitly authorize executing the workspace package.json test script")
    .option("--expected-revision <sha>", "Require workspace revision to match this exact fingerprint/SHA")
    .option("--commit-message <message>", "Custom Git commit message for the merged transaction")
    .option("--approve-unknown <json>", "Fingerprint-bound JSON approval record for a blocking unknown", collectOption, [])
    .option("--json", "Output JSON outcome")
    .action(async (workspace: string, options: RawRefactorMoveOptions) => {
      setExitCode(await handleRefactorMove(app, io, workspace, options));
    });
}
