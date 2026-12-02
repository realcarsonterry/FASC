import os from "node:os";
import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type {
  ClientPathEnvironment,
  ConfigStoreError,
  VerifiedClientName,
} from "./types.js";

function readWindowsAppData(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const appData = env["APPDATA"]?.trim();
  if (appData !== undefined && appData.length > 0) {
    return appData;
  }
  return path.join(homeDir, "AppData", "Roaming");
}

function resolveClaudeDefaultPath(
  platform: NodeJS.Platform,
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
): Result<string, ConfigStoreError> {
  if (platform === "darwin") {
    return ok(
      path.join(
        homeDir,
        "Library",
        "Application Support",
        "Claude",
        "claude_desktop_config.json",
      ),
    );
  }
  if (platform === "win32") {
    return ok(path.join(readWindowsAppData(homeDir, env), "Claude", "claude_desktop_config.json"));
  }
  return err({
    code: "DEFAULT_PATH_UNAVAILABLE",
    message: `Claude Desktop has no verified default config path on platform '${platform}'. Pass --config-path <path> explicitly or apply the manual JSON snippet.`,
  });
}

function resolveCursorDefaultPath(homeDir: string): Result<string, ConfigStoreError> {
  return ok(path.join(homeDir, ".cursor", "mcp.json"));
}

export function resolveVerifiedClientConfigPath(
  client: VerifiedClientName,
  environment: ClientPathEnvironment = {},
): Result<string, ConfigStoreError> {
  const platform = environment.platform ?? process.platform;
  const homeDir = environment.homeDir ?? os.homedir();
  const env = environment.env ?? process.env;

  if (homeDir.trim().length === 0) {
    return err({
      code: "DEFAULT_PATH_UNAVAILABLE",
      message: "Could not determine user home directory. Pass --config-path <path> explicitly.",
    });
  }

  if (client === "claude") {
    return resolveClaudeDefaultPath(platform, homeDir, env);
  }
  return resolveCursorDefaultPath(homeDir);
}
