import type { Command } from "commander";
import type { AssessArchitectureInput } from "../../workflows/assess-architecture/index.js";
import { formatAssessReportText } from "./assessFormatter.js";
import { formatJson } from "./formatters.js";
import { assessCommandArgsSchema } from "./schemas.js";
import type { AssessCommandArgs } from "./schemas.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliIo } from "./types.js";

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function parseAssessArgs(
  rawWorkspace: unknown,
  rawOptions: {
    readonly project?: unknown;
    readonly tsconfig?: unknown;
    readonly sinceDays?: string;
    readonly moduleDepth?: string;
    readonly sarif?: unknown;
    readonly includeDeadCode?: unknown;
    readonly json?: unknown;
  },
  io: CliIo,
): AssessCommandArgs | null {
  const parsed = assessCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
    sinceDays: parseOptionalInt(rawOptions.sinceDays),
    moduleDepth: parseOptionalInt(rawOptions.moduleDepth),
    sarif: rawOptions.sarif,
    includeDeadCode: Boolean(rawOptions.includeDeadCode),
    json: Boolean(rawOptions.json),
  });
  if (!parsed.success) {
    const issueMessage = parsed.error.issues.map((issue) => issue.message).join("; ");
    io.writeStderr(`Error [INVALID_ARGUMENTS]: ${issueMessage}\n`);
    return null;
  }
  return parsed.data;
}

async function handleAssess(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: {
    readonly project?: string;
    readonly tsconfig?: string;
    readonly sinceDays?: string;
    readonly moduleDepth?: string;
    readonly sarif?: readonly string[];
    readonly includeDeadCode?: boolean;
    readonly json?: boolean;
  },
): Promise<number> {
  const args = parseAssessArgs(rawWorkspace, rawOptions, io);
  if (args === null) return EXIT_USAGE_ERROR;

  const input: AssessArchitectureInput = {
    targetPath: args.workspace,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(args.sinceDays !== undefined ? { sinceDays: args.sinceDays } : {}),
    ...(args.moduleDepth !== undefined ? { moduleDepth: args.moduleDepth } : {}),
    ...(args.sarif !== undefined && args.sarif.length > 0 ? { sarifPaths: args.sarif } : {}),
    ...(args.includeDeadCode ? { includeDeadCode: true } : {}),
  };

  const result = await app.assessArchitecture(input);
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatAssessReportText(result.value));
  return EXIT_OK;
}

export function registerAssessCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command("assess")
    .description(
      "Run evidence-driven architecture quality & technical debt assessment with Git evolution churn/co-change and module topology rollup.",
    )
    .argument("<workspace>", "Path to target workspace")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--since-days <n>", "Bounded Git evolution lookback window in days (default: 90)")
    .option("--module-depth <n>", "Module topology rollup depth inside source roots (default: 2)")
    .option("--sarif <path...>", "Optional workspace-relative SARIF 2.1.0 report path(s)")
    .option("--include-dead-code", "Opt-in read-only Tier 1 dead-code scan (knip / Go deadcode)")
    .option("--json", "Output JSON report")
    .action(
      async (
        workspace: string,
        options: {
          project?: string;
          tsconfig?: string;
          sinceDays?: string;
          moduleDepth?: string;
          sarif?: string[];
          includeDeadCode?: boolean;
          json?: boolean;
        },
      ) => {
        setExitCode(await handleAssess(app, io, workspace, options));
      },
    );
}
