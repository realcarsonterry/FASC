import type { Command } from "commander";
import type { VerifyWorkspaceInput } from "../../workflows/verify-workspace/index.js";
import { parsePublicApiScopeArgs } from "../contracts/public.js";
import { buildExecutionAuthorizationFromFlags } from "./executionAuthHelper.js";
import { formatJson } from "./formatters.js";
import { verifyCommandArgsSchema } from "./schemas.js";
import type { VerifyCommandArgs } from "./schemas.js";
import {
  attachCliTestExecutionOptions,
  parseCliTestExecutionOptions,
  toWorkflowTestExecutionFields,
} from "./testExecutionOptions.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliIo } from "./types.js";
import { formatVerifyReportText } from "./verifyFormatter.js";

interface RawVerifyOptions {
  readonly project?: string;
  readonly tsconfig?: string;
  readonly allowExec?: boolean;
  readonly allowLocalToolchain?: boolean;
  readonly allowBuild?: boolean;
  readonly allowManagedService?: boolean;
  readonly typecheckEngine?: string;
  readonly publicApiMode?: string;
  readonly entryFiles?: readonly string[];
  readonly passEnv?: readonly string[];
  readonly testTarget?: string;
  readonly serviceProfileId?: string;
  readonly serviceProfileFile?: string;
  readonly externalProofRef?: string;
  readonly json?: boolean;
}

function parseVerifyArgs(
  rawWorkspace: unknown,
  rawOptions: RawVerifyOptions,
  io: CliIo,
): VerifyCommandArgs | null {
  const parsed = verifyCommandArgsSchema.safeParse({
    workspace: rawWorkspace,
    project: rawOptions.project,
    tsconfig: rawOptions.tsconfig,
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

function buildVerifyWorkspaceInput(
  args: VerifyCommandArgs,
  scopeArgs: import("../contracts/public.js").PublicApiScopeArgs,
  testExecOpts: import("./testExecutionOptions.js").ParsedCliTestExecutionOptions,
): VerifyWorkspaceInput {
  const authorization = buildExecutionAuthorizationFromFlags({
    allowProjectTests: args.allowExec,
    allowLocalToolchain: args.allowLocalToolchain,
    allowCandidateBuild: testExecOpts.allowBuild,
    allowManagedService: testExecOpts.allowManagedService,
    passEnvKeys: testExecOpts.passEnv,
    grantedByPrefix: "cli",
  });
  const testFields = toWorkflowTestExecutionFields(testExecOpts);
  return {
    targetPath: args.workspace,
    ...(args.project !== undefined ? { projectId: args.project } : {}),
    ...(args.tsconfig !== undefined ? { tsconfigPath: args.tsconfig } : {}),
    ...(scopeArgs.entryFiles !== undefined ? { publicApiEntryFiles: scopeArgs.entryFiles } : {}),
    ...(scopeArgs.scope !== undefined ? { publicApiScope: scopeArgs.scope } : {}),
    ...(args.typecheckEngine !== undefined ? { typecheckEngine: args.typecheckEngine } : {}),
    ...(testFields.passEnv !== undefined ? { passEnv: testFields.passEnv } : {}),
    ...(testFields.testTarget !== undefined ? { testTarget: testFields.testTarget } : {}),
    ...(testFields.serviceProfile !== undefined ? { serviceProfile: testFields.serviceProfile } : {}),
    ...(authorization !== undefined ? { authorization } : {}),
  };
}

async function handleVerify(
  app: CliApplication,
  io: CliIo,
  rawWorkspace: string,
  rawOptions: RawVerifyOptions,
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

  const testExecOpts = parseCliTestExecutionOptions(rawOptions, args.publicApiMode, io);
  if (testExecOpts === null) return EXIT_USAGE_ERROR;

  const result = await app.verifyWorkspace(
    buildVerifyWorkspaceInput(args, scopeArgs.value, testExecOpts),
  );
  if (!result.ok) {
    io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
    return EXIT_OPERATIONAL_ERROR;
  }

  io.writeStdout(args.json ? formatJson(result.value) : formatVerifyReportText(result.value));
  return result.value.verification.decision === "safe_to_commit"
    ? EXIT_OK
    : EXIT_OPERATIONAL_ERROR;
}

export function registerVerifyCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const verifyCmd = program
    .command("verify")
    .description("Run multi-evidence verification gates (typecheck, public API, architecture fitness, and project tests).")
    .argument("<workspace>", "Path to target workspace")
    .option("--project <projectId>", "Explicit ProjectUnitId to target in multi-project workspaces")
    .option("--tsconfig <path>", "Workspace-relative tsconfig path")
    .option("--allow-exec", "Explicitly authorize executing the workspace project test runner")
    .option(
      "--allow-local-toolchain",
      "Explicitly authorize executing the target project's local compiler (independent of --allow-exec)",
    )
    .option(
      "--typecheck-engine <engine>",
      "TypeScript check engine: builtin (default, Tier 0) or local (requires --allow-local-toolchain)",
    )
    .option(
      "--public-api-mode <mode>",
      "Public API protection scope: auto (default), package-exports, explicit-entries, all-exports, application",
    )
    .option(
      "--entry-files <path>",
      "Workspace-relative Public API entry file (repeatable; requires --public-api-mode explicit-entries)",
      (value: string, previous: readonly string[] | undefined) => [...(previous ?? []), value],
    )
    .option("--json", "Output JSON report");

  attachCliTestExecutionOptions(verifyCmd, { includeAlternativeVerification: false }).action(
    async (workspace: string, options: RawVerifyOptions) => {
      setExitCode(await handleVerify(app, io, workspace, options));
    },
  );
}
