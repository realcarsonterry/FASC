import type { Command } from "commander";
import type {
  AnalyzeWorkspaceInput,
  DiscoverWorkspaceInput,
  DoctorWorkspaceInput,
} from "../../workflows/analyze-workspace/index.js";
import type { PlanRefactorInput } from "../../workflows/plan-refactor/index.js";
import type { VerifyWorkspaceInput } from "../../workflows/verify-workspace/index.js";
import { parsePublicApiScopeArgs } from "../contracts/public.js";
import {
  formatAnalyzeReportText,
  formatDiscoverReportText,
  formatDoctorReportText,
  formatJson,
} from "./formatters.js";
import { formatPlanReportText } from "./planFormatter.js";
import {
  planCommandArgsSchema,
  verifyCommandArgsSchema,
  workspaceCommandArgsSchema,
} from "./schemas.js";
import type { PlanCommandArgs, VerifyCommandArgs, WorkspaceCommandArgs } from "./schemas.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliIo } from "./types.js";
import { formatVerifyReportText } from "./verifyFormatter.js";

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

async function handleDoctor(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: { readonly tsconfig?: string; readonly json?: boolean },
): Promise<number> {
  const args = parseWorkspaceArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;

  const input: DoctorWorkspaceInput =
    args.tsconfig !== undefined
      ? { targetPath: args.workspace, tsconfigPath: args.tsconfig }
      : { targetPath: args.workspace };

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

async function handleAnalyze(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: { readonly project?: string; readonly tsconfig?: string; readonly json?: boolean },
): Promise<number> {
  const args = parseWorkspaceArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;

  const input: AnalyzeWorkspaceInput = {
    targetPath: args.workspace,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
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

function parseVerifyArgs(
  rawWorkspace: unknown,
  rawOptions: {
    readonly project?: unknown;
    readonly tsconfig?: unknown;
    readonly allowExec?: unknown;
    readonly publicApiMode?: unknown;
    readonly entryFiles?: readonly string[];
    readonly json?: unknown;
  },
  io: CliIo,
): VerifyCommandArgs | null {
  const parsed = verifyCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    allowExec: Boolean(rawOptions.allowExec),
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

async function handleVerify(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: {
    readonly project?: string;
    readonly tsconfig?: string;
    readonly allowExec?: boolean;
    readonly publicApiMode?: string;
    readonly entryFiles?: readonly string[];
    readonly json?: boolean;
  },
): Promise<number> {
  const args = parseVerifyArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;

  const scopeArgs = parsePublicApiScopeArgs({
    ...(args.publicApiMode !== undefined ? { mode: args.publicApiMode } : {}),
    ...(args.entryFiles !== undefined && args.entryFiles.length > 0
      ? { entryFiles: args.entryFiles }
      : {}),
  });
  if (!scopeArgs.ok) {
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${scopeArgs.message}\n`);
    return EXIT_USAGE_ERROR;
  }

  const input: VerifyWorkspaceInput = {
    targetPath: args.workspace,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(scopeArgs.value.entryFiles !== undefined
      ? { publicApiEntryFiles: scopeArgs.value.entryFiles }
      : {}),
    ...(scopeArgs.value.scope !== undefined ? { publicApiScope: scopeArgs.value.scope } : {}),
    ...(args.allowExec
      ? {
          authorization: {
            granted: true as const,
            scope: "project_test_execution" as const,
            grantedBy: "cli:--allow-exec",
            reason: "Explicitly authorized via CLI --allow-exec flag.",
          },
        }
      : {}),
  };

  const result = await app.verifyWorkspace(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatVerifyReportText(result.value));
  return result.value.verification.decision === "safe_to_commit"
    ? EXIT_OK
    : EXIT_OPERATIONAL_ERROR;
}

export function registerAnalysisCommands(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command("doctor")
    .description("Inspect workspace health, detected projects, stack inventory, and revision fingerprint.")
    .argument("<workspace>", "Path to target workspace")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, options: { tsconfig?: string; json?: boolean }) => {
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
    .option("--json", "Output JSON report")
    .action(
      async (workspace: string, options: { project?: string; tsconfig?: string; json?: boolean }) => {
        setExitCode(await handleAnalyze(app, io, workspace, options));
      },
    );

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

function registerVerifyCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command("verify")
    .description("Run multi-evidence verification gates (typecheck, public API, architecture fitness, and project tests).")
    .argument("<workspace>", "Path to target workspace")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--allow-exec", "Explicitly authorize executing the workspace project test runner")
    .option(
      "--public-api-mode <mode>",
      "Public API protection scope: auto (default), package-exports, explicit-entries, all-exports, application",
    )
    .option(
      "--entry-files <path>",
      "Workspace-relative Public API entry file (repeatable; requires --public-api-mode explicit-entries)",
      (value: string, previous: readonly string[] | undefined) => [...(previous ?? []), value],
    )
    .option("--json", "Output JSON report")
    .action(
      async (
        workspace: string,
        options: {
          project?: string;
          tsconfig?: string;
          allowExec?: boolean;
          publicApiMode?: string;
          entryFiles?: readonly string[];
          json?: boolean;
        },
      ) => {
        setExitCode(await handleVerify(app, io, workspace, options));
      },
    );
}
