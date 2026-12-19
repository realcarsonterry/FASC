import type { Command } from "commander";
import type {
  PatchBlastRadiusPolicy,
  PatchExecutionMode,
  PatchIntent,
} from "../../modules/patching/public.js";
import { createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
} from "../../workflows/execute-safe-step/index.js";
import { formatPatchContractHelp } from "../contracts/public.js";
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
  readonly entryFiles?: readonly string[];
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
    entryFiles: rawOptions.entryFiles ?? [],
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

/**
 * `--entry-files` closes the phantom-option gap: the PublicApiGate error tells agents to
 * scope the public-API baseline to explicit entry files, so the CLI must actually accept
 * the option. Paths are validated as workspace-relative POSIX paths before they reach the
 * workflow, and rejections never echo a host absolute path.
 */
function toPublicApiEntryFiles(
  raw: readonly string[],
  io: CliIo,
): readonly WorkspacePath[] | null {
  const entryFiles: WorkspacePath[] = [];
  for (const value of raw) {
    const created = createWorkspacePath(value);
    if (!created.ok) {
      io.writeStderr(
        `Error [INVALID_ARGUMENTS]: --entry-files rejected '${value}' [${created.error.code}]: ${created.error.message}\n`,
      );
      return null;
    }
    entryFiles.push(created.value);
  }
  return entryFiles;
}

function resolveIntent(
  args: ParsedPatchCliArgs,
  patchData: DecodedPatchFile,
  mode: PatchExecutionMode,
): PatchIntent {
  const fallback: PatchIntent =
    mode === "lock_behavior" ? "add_characterization_tests" : "general_refactor";
  return args.intent ?? patchData.intent ?? fallback;
}

function buildBlastRadiusPolicy(
  args: ParsedPatchCliArgs,
  patchData: DecodedPatchFile,
): Partial<PatchBlastRadiusPolicy> {
  return {
    ...(patchData.policy ?? {}),
    ...(args.allowDelete ? { allowDeleteFiles: true } : {}),
    ...(args.allowTestEdits ? { allowTestFileEdits: true } : {}),
  };
}

type PatchExecutionAuthorization = NonNullable<
  ExecuteSafeRefactorStepInput["executionAuthorization"]
>;

function buildExecutionAuthorization(
  args: ParsedPatchCliArgs,
): PatchExecutionAuthorization | undefined {
  if (!args.allowExec) {
    return undefined;
  }
  return {
    granted: true,
    scope: "project_test_execution",
    grantedBy: "cli:--allow-exec",
    reason: "Explicitly authorized via CLI --allow-exec flag.",
  };
}

function buildPatchStepInput(
  args: ParsedPatchCliArgs,
  patchData: DecodedPatchFile,
  approvals: NonNullable<ReturnType<typeof parseApprovals>>,
  entryFiles: readonly WorkspacePath[],
): ExecuteSafeRefactorStepInput {
  const mode: PatchExecutionMode = args.mode ?? patchData.mode ?? "refactor";
  const intent = resolveIntent(args, patchData, mode);
  const executionAuthorization = buildExecutionAuthorization(args);

  return {
    targetPath: args.workspace,
    transform: {
      kind: "verifiedPatch",
      mode,
      intent,
      operations: patchData.operations,
      policy: buildBlastRadiusPolicy(args, patchData),
    },
    dryRun: args.dryRun,
    dependencyStrategy: buildCliDependencyStrategy(args),
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
    ...(args.commitMessage !== undefined ? { commitMessage: args.commitMessage } : {}),
    ...(entryFiles.length > 0 ? { publicApiEntryFiles: entryFiles } : {}),
    ...(approvals.length > 0 ? { approvals } : {}),
    ...(executionAuthorization !== undefined ? { executionAuthorization } : {}),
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
  const entryFiles = toPublicApiEntryFiles(args.entryFiles, io);
  if (entryFiles === null) {
    return EXIT_USAGE_ERROR;
  }

  const outcome = await app.executeSafeRefactorStep(
    buildPatchStepInput(args, patchData, approvals, entryFiles),
  );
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
    .option(
      "--entry-files <path>",
      "Workspace-relative public-API entry file scoping the PublicApiGate baseline (repeatable)",
      collectOption,
      [],
    )
    .option("--approve-unknown <json>", "Fingerprint-bound blocking unknown approval", collectOption, [])
    .option("--json", "Output JSON outcome")
    .addHelpText("after", () => `\n${formatPatchContractHelp()}`)
    .action(async (workspace: string, options: RawPatchOptions) => {
      setExitCode(await handleRefactorPatch(app, io, workspace, options));
    });
}
