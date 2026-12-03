import fs from "node:fs";
import path from "node:path";
import { err } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { runProcess } from "./runProcess.js";
import type {
  ProcessExecutionError,
  ProcessExecutionOutput,
  RunProcessOptions,
} from "./types.js";

const PACKAGE_MANAGER_COMMANDS = new Set(["npm", "pnpm", "yarn"]);

function resolveSafeNpmCliJs(
  platform: NodeJS.Platform,
  execPath: string,
  env: NodeJS.ProcessEnv,
): string | null {
  const npmExecPath = env.npm_execpath;
  if (
    typeof npmExecPath === "string" &&
    npmExecPath.length > 0 &&
    path.basename(npmExecPath).toLowerCase() === "npm-cli.js" &&
    fs.existsSync(npmExecPath)
  ) {
    return npmExecPath;
  }

  const execDir = path.dirname(execPath);
  const bundled =
    platform === "win32"
      ? path.join(execDir, "node_modules", "npm", "bin", "npm-cli.js")
      : path.resolve(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
  return fs.existsSync(bundled) ? bundled : null;
}

function findExeOnPath(binaryName: string, env: NodeJS.ProcessEnv): string | null {
  const rawPath = env.PATH ?? env.Path ?? "";
  for (const dir of rawPath.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const candidate = path.join(trimmed, `${binaryName}.exe`);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveSafePackageManagerCommand(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
): Result<{ readonly command: string; readonly args: readonly string[] }, ProcessExecutionError> {
  if (!PACKAGE_MANAGER_COMMANDS.has(command)) {
    return { ok: true, value: { command, args } };
  }

  if (command === "npm") {
    const npmCli = resolveSafeNpmCliJs(platform, execPath, env);
    if (npmCli !== null) {
      return { ok: true, value: { command: execPath, args: [npmCli, ...args] } };
    }
    if (platform === "win32") {
      return err({
        code: "SPAWN_FAILED",
        message: "Cannot run 'npm' on Windows without shell: npm-cli.js was not found.",
      });
    }
    return { ok: true, value: { command, args } };
  }

  if (platform !== "win32") {
    return { ok: true, value: { command, args } };
  }

  // On Windows, NEVER invoke .cmd/.bat shims via shell: true; require a real native .exe binary.
  const nativeExe = findExeOnPath(command, env);
  if (nativeExe !== null) {
    return { ok: true, value: { command: nativeExe, args } };
  }
  return err({
    code: "SPAWN_FAILED",
    message: `No safe shell-free '${command}' binary (.exe) was found on Windows.`,
  });
}

export async function runControlledPackageOrProcess(
  options: RunProcessOptions,
): Promise<Result<ProcessExecutionOutput, ProcessExecutionError>> {
  const resolved = resolveSafePackageManagerCommand(options.command, options.args);
  if (!resolved.ok) {
    return resolved;
  }
  return runProcess({
    ...options,
    command: resolved.value.command,
    args: resolved.value.args,
  });
}
