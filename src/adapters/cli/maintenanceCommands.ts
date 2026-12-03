import type { Command } from "commander";
import { z } from "zod";
import {
  formatSafeRollbackText,
  formatSandboxRecoverText,
  formatSandboxStatusText,
} from "./maintenanceFormatter.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";
import type { CliApplication, CliIo } from "./types.js";

const sandboxStatusOptionsSchema = z.object({
  tsconfig: z.string().trim().min(1).optional(),
  json: z.boolean().optional(),
});

const sandboxRecoverOptionsSchema = z.object({
  tsconfig: z.string().trim().min(1).optional(),
  apply: z.boolean().optional(),
  json: z.boolean().optional(),
});

const rollbackOptionsSchema = z.object({
  evidence: z.string().trim().min(1, "Evidence ID (--evidence) must be a non-empty string."),
  tsconfig: z.string().trim().min(1).optional(),
  apply: z.boolean().optional(),
  authorName: z.string().trim().min(1).optional(),
  authorEmail: z.string().trim().min(1).optional(),
  json: z.boolean().optional(),
});

function writeCliError(
  io: CliIo,
  asJson: boolean,
  code: string,
  message: string,
  setExitCode: (code: number) => void,
  exitCode: number = EXIT_OPERATIONAL_ERROR,
): void {
  if (asJson) {
    io.writeStdout(`${JSON.stringify({ ok: false, error: { code, message } }, null, 2)}\n`);
  } else {
    io.writeStderr(`Error [${code}]: ${message}\n`);
  }
  setExitCode(exitCode);
}

function registerSandboxStatusSubcommand(
  sandbox: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  sandbox
    .command("status")
    .description("Read-only diagnostic of managed worktrees, orphan refact-mcp/tx branches, and write lock.")
    .argument("<workspace>", "Target TypeScript workspace path")
    .option("--tsconfig <path>", "Explicit workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, rawOpts: unknown) => {
      const parsed = sandboxStatusOptionsSchema.safeParse(rawOpts);
      if (!parsed.success) {
        writeCliError(io, false, "INVALID_ARGUMENTS", parsed.error.message, setExitCode, EXIT_USAGE_ERROR);
        return;
      }
      const opts = parsed.data;
      const result = await app.sandboxStatus({
        workspacePath: workspace,
        ...(opts.tsconfig !== undefined ? { tsconfigPath: opts.tsconfig } : {}),
      });
      if (!result.ok) {
        writeCliError(io, opts.json === true, result.error.code, result.error.message, setExitCode);
        return;
      }
      io.writeStdout(
        opts.json === true
          ? `${JSON.stringify(result.value, null, 2)}\n`
          : formatSandboxStatusText(result.value),
      );
      setExitCode(EXIT_OK);
    });
}

function registerSandboxRecoverSubcommand(
  sandbox: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  sandbox
    .command("recover")
    .description("Recover crash-orphaned managed worktrees/branches and stale dead-PID locks (dry-run by default).")
    .argument("<workspace>", "Target TypeScript workspace path")
    .option("--apply", "Execute triple-verified cleanup (default is read-only dry-run)")
    .option("--tsconfig <path>", "Explicit workspace-relative tsconfig path")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, rawOpts: unknown) => {
      const parsed = sandboxRecoverOptionsSchema.safeParse(rawOpts);
      if (!parsed.success) {
        writeCliError(io, false, "INVALID_ARGUMENTS", parsed.error.message, setExitCode, EXIT_USAGE_ERROR);
        return;
      }
      const opts = parsed.data;
      const result = await app.sandboxRecover({
        workspacePath: workspace,
        apply: opts.apply === true,
        ...(opts.tsconfig !== undefined ? { tsconfigPath: opts.tsconfig } : {}),
      });
      if (!result.ok) {
        writeCliError(io, opts.json === true, result.error.code, result.error.message, setExitCode);
        return;
      }
      io.writeStdout(
        opts.json === true
          ? `${JSON.stringify(result.value, null, 2)}\n`
          : formatSandboxRecoverText(result.value),
      );
      setExitCode(EXIT_OK);
    });
}

function registerRollbackCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command("rollback")
    .description("Non-destructively revert a committed refactor via git revert --no-edit (dry-run by default).")
    .argument("<workspace>", "Target TypeScript workspace path")
    .requiredOption("--evidence <id>", "Committed refactor evidence ID to revert")
    .option("--apply", "Execute non-destructive git revert (default is read-only dry-run)")
    .option("--tsconfig <path>", "Explicit workspace-relative tsconfig path")
    .option("--author-name <name>", "Optional git commit author name")
    .option("--author-email <email>", "Optional git commit author email")
    .option("--json", "Output JSON report")
    .action(async (workspace: string, rawOpts: unknown) => {
      const parsed = rollbackOptionsSchema.safeParse(rawOpts);
      if (!parsed.success) {
        writeCliError(io, false, "INVALID_ARGUMENTS", parsed.error.message, setExitCode, EXIT_USAGE_ERROR);
        return;
      }
      const opts = parsed.data;
      const result = await app.safeRollback({
        workspacePath: workspace,
        evidenceId: opts.evidence,
        apply: opts.apply === true,
        ...(opts.tsconfig !== undefined ? { tsconfigPath: opts.tsconfig } : {}),
        ...(opts.authorName !== undefined ? { authorName: opts.authorName } : {}),
        ...(opts.authorEmail !== undefined ? { authorEmail: opts.authorEmail } : {}),
      });
      if (!result.ok) {
        writeCliError(io, opts.json === true, result.error.code, result.error.message, setExitCode);
        return;
      }
      io.writeStdout(
        opts.json === true
          ? `${JSON.stringify(result.value, null, 2)}\n`
          : formatSafeRollbackText(result.value),
      );
      setExitCode(EXIT_OK);
    });
}

export function registerMaintenanceCommands(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const sandbox = program
    .command("sandbox")
    .description("Inspect and recover managed sandbox worktrees, branches, and cross-process locks.");
  registerSandboxStatusSubcommand(sandbox, app, io, setExitCode);
  registerSandboxRecoverSubcommand(sandbox, app, io, setExitCode);
  registerRollbackCommand(program, app, io, setExitCode);
}
