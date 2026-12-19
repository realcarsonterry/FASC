import type { Command } from "commander";
import type { PatchFingerprintReport } from "../../workflows/patch-fingerprint/index.js";
import { formatJson } from "./formatters.js";
import type { CliApplication, CliIo } from "./types.js";
import { EXIT_OK, EXIT_OPERATIONAL_ERROR, EXIT_USAGE_ERROR } from "./types.js";

interface FingerprintOptions {
  readonly json?: unknown;
}

function formatFingerprintText(report: PatchFingerprintReport): string {
  const value = report.exists && report.fingerprint !== null ? report.fingerprint : "<absent>";
  return `${value}  ${report.path}\n`;
}

/**
 * Read-only fingerprint reader for `expectedBeforeFingerprint`.
 *
 * Never writes, never executes target code, and prints workspace-relative POSIX paths only.
 */
export function registerPatchFingerprintCommand(
  program: Command,
  app: CliApplication,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  const patchCommand = program
    .command("patch")
    .description("Read-only patch contract helpers (never write to the workspace).");

  patchCommand
    .command("fingerprint")
    .description(
      "Print the read-only SHA-256 content fingerprint that patch operations must pass as expectedBeforeFingerprint.",
    )
    .argument("<workspace>", "Path to target workspace")
    .argument("<file>", "Workspace-relative POSIX path of the file to fingerprint")
    .option("--json", "Output JSON report")
    .action((workspace: string, file: string, options: FingerprintOptions) => {
      const result = app.readPatchFingerprint({ workspacePath: workspace, filePath: file });
      if (!result.ok) {
        io.writeStderr(`Error [${result.error.code}]: ${result.error.message}\n`);
        setExitCode(
          result.error.code === "INVALID_FILE_PATH" ? EXIT_USAGE_ERROR : EXIT_OPERATIONAL_ERROR,
        );
        return;
      }
      io.writeStdout(
        options.json === true ? formatJson(result.value) : formatFingerprintText(result.value),
      );
      setExitCode(EXIT_OK);
    });
}
