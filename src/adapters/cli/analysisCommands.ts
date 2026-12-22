import type { Command } from "commander";
import type {
  AnalyzeWorkspaceInput,
  DiscoverWorkspaceInput,
  DoctorWorkspaceInput,
} from "../../workflows/analyze-workspace/index.js";
import type { PlanRefactorInput } from "../../workflows/plan-refactor/index.js";
import { parsePublicApiScopeArgs } from "../contracts/public.js";
import { buildExecutionAuthorizationFromFlags } from "./executionAuthHelper.js";
import {
  formatAnalyzeReportText,
  formatDiscoverReportText,
  formatDoctorReportText,
  formatJson,
} from "./formatters.js";
import { formatPlanReportText } from "./planFormatter.js";
import { buildCliDependencyStrategy } from "./refactorArgs.js";
import {
  analyzeCommandArgsSchema,
  doctorCommandArgsSchema,
  planCommandArgsSchema,
  workspaceCommandArgsSchema,
} from "./schemas.js";
import type {
  AnalyzeCommandArgs,
  DoctorCommandArgs,
  PlanCommandArgs,
  WorkspaceCommandArgs,
} from "./schemas.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliIo } from "./types.js";
import { registerVerifyCommand } from "./verifyCommand.js";

function parseWorkspaceArgs(
  rawWorkspace: unknown,
  rawOptions: { readonly project?: unknown; readonly tsconfig?: unknown; readonly json?: unknown },
  io: CliIo,
): WorkspaceCommandArgs | null {
  const parsed = workspaceCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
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

interface RawDoctorOptions {
  readonly project?: string;
  readonly tsconfig?: string;
  readonly explainGates?: boolean;
  readonly dependencyStrategy?: string;
  readonly packageManager?: string;
  readonly allowInstall?: boolean;
  readonly allowOnlineInstall?: boolean;
  readonly allowExec?: boolean;
  readonly allowLocalToolchain?: boolean;
  readonly typecheckEngine?: string;
  readonly publicApiMode?: string;
  readonly entryFiles?: readonly string[];
  readonly json?: boolean;
}

function parseDoctorArgs(
  rawWorkspace: unknown,
  rawOptions: RawDoctorOptions,
  io: CliIo,
): DoctorCommandArgs | null {
  const parsed = doctorCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    explainGates: Boolean(rawOptions.explainGates),
    dependencyStrategy: rawOptions.dependencyStrategy,
    packageManager: rawOptions.packageManager,
    allowInstall: Boolean(rawOptions.allowInstall),
    allowOnlineInstall: Boolean(rawOptions.allowOnlineInstall),
    allowExec: Boolean(rawOptions.allowExec),
    allowLocalToolchain: Boolean(rawOptions.allowLocalToolchain),
    typecheckEngine: rawOptions.typecheckEngine,
    publicApiMode: rawOptions.publicApiMode,
    entryFiles: rawOptions.entryFiles,
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

function buildDoctorInput(args: DoctorCommandArgs, io: CliIo): DoctorWorkspaceInput | null {
  const scopeArgs = parsePublicApiScopeArgs({
    ...(args.publicApiMode !== undefined ? { mode: args.publicApiMode } : {}),
    ...(args.entryFiles !== undefined && args.entryFiles.length > 0
      ? { entryFiles: args.entryFiles }
      : {}),
  });
  if (!scopeArgs.ok) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${scopeArgs.message}\n`);
    return null;
  }
  const authorization = buildExecutionAuthorizationFromFlags({
    allowProjectTests: args.allowExec,
    allowLocalToolchain: args.allowLocalToolchain,
    grantedByPrefix: "cli",
  });
  const depStrategy =
    args.dependencyStrategy !== undefined
      ? buildCliDependencyStrategy({
          dependencyStrategy: args.dependencyStrategy,
          packageManager: args.packageManager,
          allowInstall: args.allowInstall,
          allowOnlineInstall: args.allowOnlineInstall,
        })
      : undefined;

  return {
    targetPath: args.workspace,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.explainGates ? { explainGates: true } : {}),
    ...(depStrategy !== undefined ? { dependencyStrategy: depStrategy } : {}),
    ...(scopeArgs.value.entryFiles !== undefined
      ? { publicApiEntryFiles: scopeArgs.value.entryFiles }
      : {}),
    ...(scopeArgs.value.scope !== undefined ? { publicApiScope: scopeArgs.value.scope } : {}),
    ...(args.typecheckEngine !== undefined ? { typecheckEngine: args.typecheckEngine } : {}),
    ...(authorization !== undefined ? { executionAuthorization: authorization } : {}),
  };
}

async function handleDoctor(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: RawDoctorOptions,
): Promise<number> {
  const args = parseDoctorArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;
  const input = buildDoctorInput(args, io);
  if (input === null) return EXIT_USAGE_ERROR;

  const result = await app.doctorWorkspace(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatDoctorReportText(result.value));
  return result.value.status === "unhealthy" ? EXIT_OPERATIONAL_ERROR : EXIT_OK;
}

async function handleDiscover(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: { readonly tsconfig?: string; readonly json?: boolean },
): Promise<number> {
  const args = parseWorkspaceArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;

  const input: DiscoverWorkspaceInput =
    args.tsconfig !== undefined
      ? { targetPath: args.workspace, tsconfigPath: args.tsconfig }
      : { targetPath: args.workspace };

  const result = await app.discoverWorkspace(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatDiscoverReportText(result.value));
  return EXIT_OK;
}

interface RawAnalyzeOptions {
  readonly project?: string;
  readonly tsconfig?: string;
  readonly view?: string;
  readonly unknownsLimit?: string;
  readonly onlyBlocking?: boolean;
  readonly json?: boolean;
}

function parseAnalyzeArgs(
  rawWorkspace: unknown,
  rawOptions: RawAnalyzeOptions,
  io: CliIo,
): AnalyzeCommandArgs | null {
  const rawLimit =
    rawOptions.unknownsLimit !== undefined ? Number(rawOptions.unknownsLimit) : undefined;
  const parsed = analyzeCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    view: rawOptions.view,
    unknownsLimit: rawLimit,
    onlyBlocking: Boolean(rawOptions.onlyBlocking),
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

async function handleAnalyze(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: RawAnalyzeOptions,
): Promise<number> {
  const args = parseAnalyzeArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;

  const input: AnalyzeWorkspaceInput = {
    targetPath: args.workspace,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.view !== undefined ? { view: args.view } : {}),
    ...(args.unknownsLimit !== undefined ? { unknownsLimit: args.unknownsLimit } : {}),
    ...(args.onlyBlocking ? { onlyBlocking: true } : {}),
  };

  const result = await app.analyzeWorkspace(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatAnalyzeReportText(result.value));
  return EXIT_OK;
}

function parsePlanArgs(
  rawWorkspace: unknown,
  rawOptions: {
    readonly project?: unknown;
    readonly tsconfig?: unknown;
    readonly sarif?: unknown;
    readonly json?: unknown;
  },
  io: CliIo,
): PlanCommandArgs | null {
  const parsed = planCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    sarif: rawOptions.sarif,
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

async function handlePlan(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: {
    readonly project?: string;
    readonly tsconfig?: string;
    readonly sarif?: readonly string[];
    readonly json?: boolean;
  },
): Promise<number> {
  const args = parsePlanArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;

  const input: PlanRefactorInput = {
    targetPath: args.workspace,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.sarif !== undefined && args.sarif.length > 0 ? { sarifPaths: args.sarif } : {}),
  };

  const result = await app.planRefactor(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatPlanReportText(result.value));
  return EXIT_OK;
}

export function registerAnalysisCommands(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command("doctor")
    .description("Inspect workspace health, detected projects, stack inventory, revision fingerprint, and optional Tier 0 gate plan.")
    .argument("<workspace>", "Path to target workspace")
    .option("--project <projectId>", "Explicit ProjectUnitId to target for --explain-gates")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--explain-gates", "Output Tier 0 read-only verification gate preflight plan without executing compilers, installs, or tests")
    .option("--dependency-strategy <strategy>", "Worktree dependency strategy to preview with --explain-gates")
    .option("--package-manager <pm>", "Package manager for explicit-install preview")
    .option("--allow-install", "Preview authorized offline --ignore-scripts install in --explain-gates")
    .option("--allow-online-install", "Preview online install in --explain-gates")
    .option("--allow-exec", "Preview project_test_execution authorization in --explain-gates")
    .option("--allow-local-toolchain", "Preview local_toolchain_execution authorization in --explain-gates")
    .option("--typecheck-engine <engine>", "Preview builtin or local typecheck engine in --explain-gates")
    .option("--public-api-mode <mode>", "Preview Public API protection scope in --explain-gates")
    .option(
      "--entry-files <path>",
      "Preview explicit Public API entry files in --explain-gates",
      (value: string, previous: readonly string[] | undefined) => [...(previous ?? []), value],
    )
    .option("--json", "Output JSON report")
    .action(async (workspace: string, options: RawDoctorOptions) => {
      setExitCode(await handleDoctor(app, io, workspace, options));
    });

  program
    .command("discover")
    .description("Discover all project units, language distribution, stack fingerprints, capabilities, and shared contracts.")
    .argument("<workspace>", "Path to target workspace")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, options: { tsconfig?: string; json?: boolean }) => {
      setExitCode(await handleDiscover(app, io, workspace, options));
    });

  program
    .command("analyze")
    .description("Analyze dependency graph, cycles, hotspots, and static unknowns (single project or polyglot workspace).")
    .argument("<workspace>", "Path to target workspace")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--view <view>", "Graph projection view: facts | files | runtime | packages")
    .option("--unknowns-limit <n>", "Limit displayed unknowns (approval and fitness gates always read full unknowns)")
    .option("--only-blocking", "Display only blocking unknowns (approval and fitness gates always read full unknowns)")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, options: RawAnalyzeOptions) => {
      setExitCode(await handleAnalyze(app, io, workspace, options));
    });

  program
    .command("plan")
    .description("Build a conservative bottom-up micro-refactor plan isolating cycles and blocking unknowns.")
    .argument("<workspace>", "Path to target workspace")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--sarif <path...>", "Optional workspace-relative SARIF 2.1.0 report path(s)")
    .option("--json", "Output JSON report")
    .action(
      async (
        workspace: string,
        options: { project?: string; tsconfig?: string; sarif?: string[]; json?: boolean },
      ) => {
        setExitCode(await handlePlan(app, io, workspace, options));
      },
    );

  registerVerifyCommand(program, app, io, setExitCode);
}
