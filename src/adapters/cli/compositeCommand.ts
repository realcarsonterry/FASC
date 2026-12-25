import fs from "node:fs";
import type { Command } from "commander";
import { z } from "zod";
import type {
  CompositeChangesetRequest,
  ExecuteSafeRefactorStepInput,
  SafeRefactorOutcome,
} from "../../workflows/execute-safe-step/index.js";
import {
  compositeChangesetStrictSchema,
  normalizeCompositeChangesetContract,
  parsePublicApiScopeArgs,
} from "../contracts/public.js";
import type { PublicApiScopeArgs } from "../contracts/public.js";
import { buildExecutionAuthorizationFromFlags } from "./executionAuthHelper.js";
import { formatJson } from "./formatters.js";
import { buildCliDependencyStrategy, parseApprovals } from "./refactorArgs.js";
import { formatSafeRefactorOutcomeText } from "./refactorFormatter.js";
import {
  attachCliTestExecutionOptions,
  parseCliTestExecutionOptions,
  toWorkflowTestExecutionFields,
} from "./testExecutionOptions.js";
import type {
  ParsedCliTestExecutionOptions,
  RawCliTestExecutionOptions,
} from "./testExecutionOptions.js";
import type { CliApplication, CliIo } from "./types.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";

const DEPENDENCY_STRATEGY_KINDS = ["none", "node-path-readonly", "explicit-install"] as const;
const SUPPORTED_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn"] as const;

interface RawCompositeOptions extends RawCliTestExecutionOptions {
  readonly planFile?: unknown;
  readonly project?: unknown;
  readonly tsconfig?: unknown;
  readonly dryRun?: unknown;
  readonly allowExec?: unknown;
  readonly allowLocalToolchain?: unknown;
  readonly typecheckEngine?: unknown;
  readonly dependencyStrategy?: unknown;
  readonly packageManager?: unknown;
  readonly allowInstall?: unknown;
  readonly allowOnlineInstall?: unknown;
  readonly expectedRevision?: unknown;
  readonly commitMessage?: unknown;
  readonly entryFiles?: readonly string[];
  readonly publicApiMode?: unknown;
  readonly approveUnknown?: readonly string[];
  readonly json?: unknown;
}

const compositeCliOptionsSchema = z
  .object({
    workspace: z.string().trim().min(1, "Workspace path must be non-empty."),
    planFile: z.string().trim().min(1, "--plan-file must be a non-empty path."),
    project: z.string().trim().min(1).optional(),
    tsconfig: z.string().trim().min(1).optional(),
    dryRun: z.boolean().default(false),
    allowExec: z.boolean().default(false),
    allowLocalToolchain: z.boolean().default(false),
    typecheckEngine: z.enum(["builtin", "local"]).optional(),
    dependencyStrategy: z.enum(DEPENDENCY_STRATEGY_KINDS).default("none"),
    packageManager: z.enum(SUPPORTED_PACKAGE_MANAGERS).optional(),
    allowInstall: z.boolean().default(false),
    allowOnlineInstall: z.boolean().default(false),
    expectedRevision: z.string().trim().min(1).optional(),
    commitMessage: z.string().trim().min(1).optional(),
    entryFiles: z
      .array(z.string().trim().min(1, "--entry-files must be a non-empty workspace-relative path."))
      .default([]),
    publicApiMode: z.string().trim().min(1).optional(),
    approveUnknown: z.array(z.string()).default([]),
    json: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.dependencyStrategy === "explicit-install" && data.packageManager === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["packageManager"],
        message: "--package-manager is required when --dependency-strategy is 'explicit-install'.",
      });
    }
    if (data.dependencyStrategy !== "explicit-install" && data.packageManager !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["packageManager"],
        message: "--package-manager is only allowed when --dependency-strategy is 'explicit-install'.",
      });
    }
  });

type ParsedCompositeCliArgs = z.infer<typeof compositeCliOptionsSchema>;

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

function readNodeErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "UNKNOWN";
}

function readCompositePlanFile(planFilePath: string, io: CliIo): CompositeChangesetRequest | null {
  let rawText: string;
  try {
    rawText = fs.readFileSync(planFilePath, "utf8");
  } catch (error: unknown) {
    io.writeStderr(
      `Error [INVALID_ARGUMENTS]: Failed to read --plan-file (${readNodeErrorCode(error)}).\n`,
    );
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    io.writeStderr("Error [INVALID_ARGUMENTS]: --plan-file must contain valid JSON.\n");
    return null;
  }
  const validated = compositeChangesetStrictSchema.safeParse(decoded);
  if (!validated.success) {
    const detail = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: Invalid --plan-file: ${detail}\n`);
    return null;
  }
  return normalizeCompositeChangesetContract(validated.data);
}

function parseCompositeCliArgs(
  rawWorkspace: string,
  rawOptions: RawCompositeOptions,
  io: CliIo,
): ParsedCompositeCliArgs | null {
  const parsed = compositeCliOptionsSchema.safeParse({
    workspace: rawWorkspace,
    planFile: rawOptions.planFile,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    dryRun: Boolean(rawOptions.dryRun),
    allowExec: Boolean(rawOptions.allowExec),
    allowLocalToolchain: Boolean(rawOptions.allowLocalToolchain),
    typecheckEngine: rawOptions.typecheckEngine,
    dependencyStrategy: rawOptions.dependencyStrategy ?? "none",
    packageManager: rawOptions.packageManager,
    allowInstall: Boolean(rawOptions.allowInstall),
    allowOnlineInstall: Boolean(rawOptions.allowOnlineInstall),
    expectedRevision: rawOptions.expectedRevision,
    commitMessage: rawOptions.commitMessage,
    entryFiles: rawOptions.entryFiles ?? [],
    publicApiMode: rawOptions.publicApiMode,
    approveUnknown: rawOptions.approveUnknown ?? [],
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    io.writeStderr(
      `Error [INVALID_ARGUMENTS]: ${parsed.error.issues.map((i) => i.message).join("; ")}\n`,
    );
    return null;
  }
  return parsed.data;
}

function buildCompositeStepInput(
  args: ParsedCompositeCliArgs,
  transform: CompositeChangesetRequest,
  approvals: NonNullable<ReturnType<typeof parseApprovals>>,
  scopeArgs: PublicApiScopeArgs,
  testExecOpts: ParsedCliTestExecutionOptions,
): ExecuteSafeRefactorStepInput {
  const executionAuthorization = buildExecutionAuthorizationFromFlags({
    allowProjectTests: args.allowExec,
    allowLocalToolchain: args.allowLocalToolchain,
    allowCandidateBuild: testExecOpts.allowBuild,
    allowManagedService: testExecOpts.allowManagedService,
    passEnvKeys: testExecOpts.passEnv,
    grantedByPrefix: "cli",
  });
  return {
    targetPath: args.workspace,
    transform,
    dryRun: args.dryRun,
    dependencyStrategy: buildCliDependencyStrategy(args),
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
    ...(args.commitMessage !== undefined ? { commitMessage: args.commitMessage } : {}),
    ...(scopeArgs.entryFiles !== undefined ? { publicApiEntryFiles: scopeArgs.entryFiles } : {}),
    ...(scopeArgs.scope !== undefined ? { publicApiScope: scopeArgs.scope } : {}),
    ...(approvals.length > 0 ? { approvals } : {}),
    ...(args.typecheckEngine !== undefined ? { typecheckEngine: args.typecheckEngine } : {}),
    ...toWorkflowTestExecutionFields(testExecOpts),
    ...(executionAuthorization !== undefined ? { executionAuthorization } : {}),
  };
}

async function handleRefactorComposite(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: RawCompositeOptions,
): Promise<number> {
  const args = parseCompositeCliArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;
  const approvals = parseApprovals(args.approveUnknown, io);
  if (approvals === null) return EXIT_USAGE_ERROR;
  const transform = readCompositePlanFile(args.planFile, io);
  if (transform === null) return EXIT_USAGE_ERROR;
  const scopeParsed = parsePublicApiScopeArgs({
    ...(args.publicApiMode !== undefined ? { mode: args.publicApiMode } : {}),
    ...(args.entryFiles.length > 0 ? { entryFiles: args.entryFiles } : {}),
  });
  if (!scopeParsed.ok) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${scopeParsed.message}\n`);
    return EXIT_USAGE_ERROR;
  }
  const testExecOpts = parseCliTestExecutionOptions(rawOptions, args.publicApiMode, io);
  if (testExecOpts === null) return EXIT_USAGE_ERROR;

  const outcome = await app.executeSafeRefactorStep(
    buildCompositeStepInput(args, transform, approvals, scopeParsed.value, testExecOpts),
  );
  io.writeStdout(args.json ? formatJson(outcome) : formatSafeRefactorOutcomeText(outcome));
  return mapExitCode(outcome);
}

export function registerCompositeSubcommand(
  refactorCommand: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const cmd = refactorCommand
    .command("composite")
    .description(
      "Execute a rollback-safe single-worktree compositeChangeset (e.g., extract_function, split_module, decouple_class) with optional StructuralGoal verification.",
    )
    .argument("<workspace>", "Path to target workspace")
    .requiredOption("--plan-file <jsonPath>", "Path to JSON compositeChangeset plan file")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--dry-run", "Preview composite plan and checks without writing files or touching Git")
    .option("--allow-exec", "Explicitly authorize executing package.json#scripts.test")
    .option(
      "--allow-local-toolchain",
      "Explicitly authorize executing the target project's local compiler (independent of --allow-exec)",
    )
    .option("--typecheck-engine <engine>", "TypeScript check engine: builtin (default) or local")
    .option("--dependency-strategy <strategy>", "Worktree dependency strategy", "none")
    .option("--package-manager <pm>", "Package manager for explicit-install")
    .option("--allow-install", "Authorize offline --ignore-scripts dependency install in worktree")
    .option("--allow-online-install", "Allow network access during authorized explicit-install")
    .option("--expected-revision <sha>", "Require exact workspace revision fingerprint/SHA")
    .option("--commit-message <message>", "Custom Git commit message")
    .option("--entry-files <path>", "Workspace-relative public-API entry file (repeatable)", collectOption, [])
    .option("--public-api-mode <mode>", "Public API protection scope")
    .option("--approve-unknown <json>", "Fingerprint-bound blocking unknown approval", collectOption, [])
    .option("--json", "Output JSON outcome");

  attachCliTestExecutionOptions(cmd, { includeAlternativeVerification: true }).action(
    async (workspace: string, options: RawCompositeOptions) => {
      setExitCode(await handleRefactorComposite(app, io, workspace, options));
    },
  );
}
