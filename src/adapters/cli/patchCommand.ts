import type { Command } from "commander";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchIntent,
} from "../../modules/patching/public.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
} from "../../workflows/execute-safe-step/index.js";
import { formatJson } from "./formatters.js";
import { patchCliOptionsSchema, readPatchFile } from "./patchFileLoader.js";
import type { DecodedPatchFile, ParsedPatchCliArgs } from "./patchFileLoader.js";
import { buildCliDependencyStrategy, parseApprovals } from "./refactorArgs.js";
import { formatSafeRefactorOutcomeText } from "./refactorFormatter.js";
import type { CliApplication, CliIo } from "./types.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";

interface RawPatchOptions {
  readonly patchFile?: unknown;
  readonly project?: unknown;
  readonly tsconfig?: unknown;
  readonly mode?: unknown;
  readonly intent?: unknown;
  readonly allowDelete?: unknown;
  readonly allowTestEdits?: unknown;
  readonly dryRun?: unknown;
  readonly allowExec?: unknown;
  readonly dependencyStrategy?: unknown;
  readonly packageManager?: unknown;
  readonly allowInstall?: unknown;
  readonly allowOnlineInstall?: unknown;
  readonly expectedRevision?: unknown;
  readonly commitMessage?: unknown;
  readonly approveUnknown?: readonly string[];
  readonly json?: unknown;
}

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function mapExitCode(outcome: SafeRefactorOutcome): number {
  return outcome.status === "dry_run_ready" ||
    outcome.status === "committed" ||
    outcome.status === "committed_with_cleanup_warning"
    ? EXIT_OK
    : EXIT_OPERATIONAL_ERROR;
}

function parsePatchCliArgs(
  rawWorkspace: string,
  rawOptions: RawPatchOptions,
  io: CliIo,
): ParsedPatchCliArgs | null {
  const parsedArgs = patchCliOptionsSchema.safeParse({
    workspace: rawWorkspace,
    patchFile: rawOptions.patchFile,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    mode: rawOptions.mode,
    intent: rawOptions.intent,
    allowDelete: Boolean(rawOptions.allowDelete),
    allowTestEdits: Boolean(rawOptions.allowTestEdits),
    dryRun: Boolean(rawOptions.dryRun),
    allowExec: Boolean(rawOptions.allowExec),
    dependencyStrategy: rawOptions.dependencyStrategy ?? "none",
    packageManager: rawOptions.packageManager,
    allowInstall: Boolean(rawOptions.allowInstall),
    allowOnlineInstall: Boolean(rawOptions.allowOnlineInstall),
    expectedRevision: rawOptions.expectedRevision,
    commitMessage: rawOptions.commitMessage,
    approveUnknown: rawOptions.approveUnknown ?? [],
    json: Boolean(rawOptions.json),
  });
  if (!parsedArgs.success) {
    io.writeStderr(
      `Error [INVALID_ARGUMENTS]: ${parsedArgs.error.issues.map((i) => i.message).join("; ")}\n`,
    );
    return null;
  }
  return parsedArgs.data;
}

function buildPatchStepInput(
  args: ParsedPatchCliArgs,
  patchData: DecodedPatchFile,
  approvals: NonNullable<ReturnType<typeof parseApprovals>>,
): ExecuteSafeRefactorStepInput {
  const mode: PatchExecutionMode = args.mode ?? patchData.mode ?? "refactor";
  const intent: PatchIntent =
    args.intent ??
    patchData.intent ??
    (mode === "lock_behavior" ? "add_characterization_tests" : "general_refactor");
  const policy: Partial<PatchBlastRadiusPolicy> = {
    ...(patchData.policy ?? {}),
    ...(args.allowDelete ? { allowDeleteFiles: true } : {}),
    ...(args.allowTestEdits ? { allowTestFileEdits: true } : {}),
  };

  return {
    targetPath: args.workspace,
    transform: { kind: "verifiedPatch", mode, intent, operations: patchData.operations, policy },
    dryRun: args.dryRun,
    dependencyStrategy: buildCliDependencyStrategy(args),
    ...(args.project !== undefined ? { projectId: args.project } : {}),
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
}

async function handleRefactorPatch(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: RawPatchOptions,
): Promise<number> {
  const args = parsePatchCliArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }
  const approvals = parseApprovals(args.approveUnknown, io);
  if (approvals === null) {
    return EXIT_USAGE_ERROR;
  }
  const patchData = readPatchFile(args.patchFile, io);
  if (patchData === null) {
    return EXIT_USAGE_ERROR;
  }

  const outcome = await app.executeSafeRefactorStep(buildPatchStepInput(args, patchData, approvals));
  io.writeStdout(args.json ? formatJson(outcome) : formatSafeRefactorOutcomeText(outcome));
  return mapExitCode(outcome);
}

export function registerPatchSubcommand(
  refactorCommand: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  refactorCommand
    .command("patch")
    .description("Apply a controlled multi-file verified patch inside a Git worktree transaction.")
    .argument("<workspace>", "Path to target TypeScript workspace")
    .requiredOption("--patch-file <jsonPath>", "Path to JSON patch file")
    .option("--mode <mode>", "Patch execution mode: refactor (default) or lock_behavior")
    .option("--intent <intent>", "Explicit patch intent")
    .option("--allow-delete", "Explicitly allow deleting files")
    .option("--allow-test-edits", "Explicitly allow editing test files in refactor mode")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--dry-run", "Preview patch plan and checks without writing files or touching Git")
    .option("--allow-exec", "Explicitly authorize executing package.json#scripts.test")
    .option("--dependency-strategy <strategy>", "Worktree dependency strategy", "none")
    .option("--package-manager <pm>", "Package manager for explicit-install")
    .option("--allow-install", "Authorize offline --ignore-scripts dependency install in worktree")
    .option("--allow-online-install", "Allow network access during authorized explicit-install")
    .option("--expected-revision <sha>", "Require exact workspace revision fingerprint/SHA")
    .option("--commit-message <message>", "Custom Git commit message")
    .option("--approve-unknown <json>", "Fingerprint-bound blocking unknown approval", collectOption, [])
    .option("--json", "Output JSON outcome")
    .action(async (workspace: string, options: RawPatchOptions) => {
      setExitCode(await handleRefactorPatch(app, io, workspace, options));
    });
}
