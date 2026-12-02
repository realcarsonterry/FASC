import { Command, CommanderError } from "commander";
import type {
  AnalyzeWorkspaceInput,
  DoctorWorkspaceInput,
} from "../../workflows/analyze-workspace/index.js";
import type { PlanRefactorInput } from "../../workflows/plan-refactor/index.js";
import type { VerifyWorkspaceInput } from "../../workflows/verify-workspace/index.js";
import {
  formatAnalyzeReportText,
  formatDoctorReportText,
  formatJson,
} from "./formatters.js";
import { formatPlanReportText } from "./planFormatter.js";
import { registerRefactorCommand } from "./refactorCommand.js";
import { verifyCommandArgsSchema, workspaceCommandArgsSchema } from "./schemas.js";
import type { VerifyCommandArgs, WorkspaceCommandArgs } from "./schemas.js";
import { registerSetupCommand } from "./setupCommand.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliCommandHooks, CliIo } from "./types.js";
import { formatVerifyReportText } from "./verifyFormatter.js";

export { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
export type { CliApplication, CliCommandHooks, CliIo } from "./types.js";

const DEFAULT_IO: CliIo = {
  writeStdout: (text: string) => {
    process.stdout.write(text);
  },
  writeStderr: (text: string) => {
    process.stderr.write(text);
  },
};

function parseArgs(
  rawWorkspace: unknown,
  rawOptions: { readonly tsconfig?: unknown; readonly json?: unknown },
  io: CliIo,
): WorkspaceCommandArgs | null {
  const parsed = workspaceCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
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
  const args = parseArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }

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

async function handleAnalyze(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: { readonly tsconfig?: string; readonly json?: boolean },
): Promise<number> {
  const args = parseArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }

  const input: AnalyzeWorkspaceInput =
    args.tsconfig !== undefined
      ? { targetPath: args.workspace, tsconfigPath: args.tsconfig }
      : { targetPath: args.workspace };

  const result = await app.analyzeWorkspace(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatAnalyzeReportText(result.value));
  return EXIT_OK;
}

async function handlePlan(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: { readonly tsconfig?: string; readonly json?: boolean },
): Promise<number> {
  const args = parseArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }

  const input: PlanRefactorInput =
    args.tsconfig !== undefined
      ? { targetPath: args.workspace, tsconfigPath: args.tsconfig }
      : { targetPath: args.workspace };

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
    readonly tsconfig?: unknown;
    readonly allowExec?: unknown;
    readonly json?: unknown;
  },
  io: CliIo,
): VerifyCommandArgs | null {
  const parsed = verifyCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    tsconfig: rawOptions.tsconfig,
    allowExec: Boolean(rawOptions.allowExec),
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
    readonly tsconfig?: string;
    readonly allowExec?: boolean;
    readonly json?: boolean;
  },
): Promise<number> {
  const args = parseVerifyArgs(rawWorkspace, rawOptions, io);
  if (args === null) {
    return EXIT_USAGE_ERROR;
  }

  const input: VerifyWorkspaceInput = {
    targetPath: args.workspace,
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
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

function registerServeCommand(
  program: Command,
  io: CliIo,
  hooks: CliCommandHooks,
  setExitCode: (code: number) => void,
): void {
  program
    .command("serve")
    .description("Start the MCP stdio server (stdout reserved exclusively for JSON-RPC frames).")
    .action(async () => {
      if (hooks.serveMcp === undefined) {
        io.writeStderr("Error [MCP_UNAVAILABLE]: MCP server entrypoint is not configured.\n");
        setExitCode(EXIT_OPERATIONAL_ERROR);
        return;
      }
      setExitCode(await hooks.serveMcp());
    });
}

function createProgram(
  app: CliApplication,
  io: CliIo,
  hooks: CliCommandHooks,
  setExitCode: (code: number) => void,
): Command {
  const program = new Command();
  program
    .name("refact-mcp")
    .description("Read-only architecture analysis and rollback-safe TypeScript refactoring tool.")
    .version("0.1.0")
    .exitOverride()
    .configureOutput({
      writeOut: (str: string) => io.writeStdout(str),
      writeErr: (str: string) => io.writeStderr(str),
    });

  program
    .command("doctor")
    .description("Inspect workspace health, tsconfig availability, and revision fingerprint.")
    .argument("<workspace>", "Path to target TypeScript workspace")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, options: { tsconfig?: string; json?: boolean }) => {
      setExitCode(await handleDoctor(app, io, workspace, options));
    });

  program
    .command("analyze")
    .description("Analyze TypeScript dependency graph, cycles, hotspots, and static unknowns.")
    .argument("<workspace>", "Path to target TypeScript workspace")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, options: { tsconfig?: string; json?: boolean }) => {
      setExitCode(await handleAnalyze(app, io, workspace, options));
    });

  program
    .command("plan")
    .description("Build a conservative bottom-up micro-refactor plan isolating cycles and blocking unknowns.")
    .argument("<workspace>", "Path to target TypeScript workspace")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, options: { tsconfig?: string; json?: boolean }) => {
      setExitCode(await handlePlan(app, io, workspace, options));
    });

  program
    .command("verify")
    .description("Run multi-evidence verification gates (typecheck, public API, and project tests).")
    .argument("<workspace>", "Path to target TypeScript workspace")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--allow-exec", "Explicitly authorize executing the workspace package.json test script")
    .option("--json", "Output JSON report")
    .action(
      async (
        workspace: string,
        options: { tsconfig?: string; allowExec?: boolean; json?: boolean },
      ) => {
        setExitCode(await handleVerify(app, io, workspace, options));
      },
    );

  registerRefactorCommand(program, app, io, setExitCode);
  registerSetupCommand(program, app, io, setExitCode);
  registerServeCommand(program, io, hooks, setExitCode);

  return program;
}

export async function runCli(
  argv: readonly string[],
  app: CliApplication,
  io: CliIo = DEFAULT_IO,
  hooks: CliCommandHooks = {},
): Promise<number> {
  let exitCode = EXIT_OK;
  const program = createProgram(app, io, hooks, (code) => {
    exitCode = code;
  });

  try {
    await program.parseAsync([...argv]);
    return exitCode;
  } catch (error: unknown) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) {
        return EXIT_OK;
      }
      return EXIT_USAGE_ERROR;
    }
    const message = error instanceof Error ? error.message : "Unexpected CLI failure.";
    io.writeStderr(`Error [UNEXPECTED_ERROR]: ${message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }
}
