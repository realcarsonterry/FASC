import type { Command } from "commander";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
  SafeRefactorTransformRequest,
} from "../../workflows/execute-safe-step/index.js";
import { parsePublicApiScopeArgs } from "../contracts/public.js";
import { buildExecutionAuthorizationFromFlags } from "./executionAuthHelper.js";
import { formatJson } from "./formatters.js";
import { registerPatchSubcommand } from "./patchCommand.js";
import {
  buildCliDependencyStrategy,
  parseApprovals,
  parseMoveArgs,
  parseRenameArgs,
} from "./refactorArgs.js";
import type { RawRefactorMoveOptions, RawRefactorRenameOptions } from "./refactorArgs.js";
import { formatSafeRefactorOutcomeText } from "./refactorFormatter.js";
import type { CliApplication, CliIo } from "./types.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function collectEntryFiles(value: string, previous: readonly string[] | undefined): string[] {
  return [...(previous ?? []), value];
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

interface CommonParsedRefactorArgs {
  readonly workspace: string;
  readonly tsconfig?: string | undefined;
  readonly dryRun: boolean;
  readonly allowExec: boolean;
  readonly allowLocalToolchain: boolean;
  readonly typecheckEngine?: "builtin" | "local" | undefined;
  readonly dependencyStrategy: "none" | "node-path-readonly" | "explicit-install";
  readonly packageManager?: "npm" | "pnpm" | "yarn" | undefined;
  readonly allowInstall: boolean;
  readonly allowOnlineInstall: boolean;
  readonly expectedRevision?: string | undefined;
  readonly commitMessage?: string | undefined;
  readonly approveUnknown: readonly string[];
  readonly publicApiMode?: string | undefined;
  readonly entryFiles?: readonly string[] | undefined;
  readonly json: boolean;
}

async function runSafeRefactorStep(
  app: CliApplication,
  io: CliIo,
  commonArgs: CommonParsedRefactorArgs,
  transform: SafeRefactorTransformRequest,
): Promise<number> {
  const approvals = parseApprovals(commonArgs.approveUnknown, io);
  if (approvals === null) {
    return EXIT_USAGE_ERROR;
  }

  const scopeArgs = parsePublicApiScopeArgs({
    ...(commonArgs.publicApiMode !== undefined ? { mode: commonArgs.publicApiMode } : {}),
    ...(commonArgs.entryFiles !== undefined && commonArgs.entryFiles.length > 0
      ? { entryFiles: commonArgs.entryFiles }
      : {}),
  });
  if (!scopeArgs.ok) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${scopeArgs.message}\n`);
    return EXIT_USAGE_ERROR;
  }

  const dependencyStrategy = buildCliDependencyStrategy(commonArgs);
  const executionAuthorization = buildExecutionAuthorizationFromFlags({
    allowProjectTests: commonArgs.allowExec,
    allowLocalToolchain: commonArgs.allowLocalToolchain,
    grantedByPrefix: "cli",
  });
  const input: ExecuteSafeRefactorStepInput = {
    targetPath: commonArgs.workspace,
    transform,
    dryRun: commonArgs.dryRun,
    dependencyStrategy,
    ...(commonArgs.tsconfig !== undefined ? { tsconfigPath: commonArgs.tsconfig } : {}),
    ...(commonArgs.expectedRevision !== undefined
      ? { expectedRevision: commonArgs.expectedRevision }
      : {}),
    ...(commonArgs.commitMessage !== undefined
      ? { commitMessage: commonArgs.commitMessage }
      : {}),
    ...(approvals.length > 0 ? { approvals } : {}),
    ...(scopeArgs.value.entryFiles !== undefined
      ? { publicApiEntryFiles: scopeArgs.value.entryFiles }
      : {}),
    ...(scopeArgs.value.scope !== undefined ? { publicApiScope: scopeArgs.value.scope } : {}),
    ...(commonArgs.typecheckEngine !== undefined
      ? { typecheckEngine: commonArgs.typecheckEngine }
      : {}),
    ...(executionAuthorization !== undefined ? { executionAuthorization } : {}),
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
  return runSafeRefactorStep(app, io, args, {
    kind: "moveSymbol",
    symbolId: args.symbol,
    targetFile: args.to,
    preserveReExport: args.preserveReExport,
  });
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
  return runSafeRefactorStep(app, io, args, {
    kind: "renameSymbol",
    symbolId: args.symbol,
    newName: args.newName,
  });
}

function attachSharedRefactorOptions(command: Command): Command {
  return command
    .argument("<workspace>", "Path to target TypeScript workspace")
    .requiredOption("--symbol <symbolId>", "Stable SymbolId to refactor")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--dry-run", "Preview plan and blocking unknown checks without writing files or touching Git")
    .option("--allow-exec", "Explicitly authorize executing the workspace package.json test script")
    .option(
      "--allow-local-toolchain",
      "Explicitly authorize executing the target project's local compiler (independent of --allow-exec)",
    )
    .option(
      "--typecheck-engine <engine>",
      "TypeScript check engine: builtin (default, Tier 0) or local (requires --allow-local-toolchain)",
    )
    .option(
      "--dependency-strategy <strategy>",
      "Worktree dependency strategy: none (default), node-path-readonly, or explicit-install",
      "none",
    )
    .option(
      "--package-manager <pm>",
      "Package manager for explicit-install strategy: npm, pnpm, or yarn",
    )
    .option(
      "--allow-install",
      "Explicitly authorize offline, --ignore-scripts dependency installation inside the worktree",
    )
    .option(
      "--allow-online-install",
      "Allow network access during authorized explicit-install (default is offline-only)",
    )
    .option("--expected-revision <sha>", "Require workspace revision to match this exact fingerprint/SHA")
    .option("--commit-message <message>", "Custom Git commit message for the merged transaction")
    .option(
      "--approve-unknown <json>",
      "Fingerprint-bound JSON approval record for a blocking unknown",
      collectOption,
      [],
    )
    .option(
      "--public-api-mode <mode>",
      "Public API protection scope: auto (default), package-exports, explicit-entries, all-exports, application",
    )
    .option(
      "--entry-files <path>",
      "Workspace-relative Public API entry file (repeatable; requires --public-api-mode explicit-entries)",
      collectEntryFiles,
    )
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

  registerPatchSubcommand(refactor, app, io, setExitCode);
}
