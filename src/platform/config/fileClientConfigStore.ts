import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { resolveVerifiedClientConfigPath } from "./clientPaths.js";
import type {
  ClientPathEnvironment,
  ConfigStoreError,
  ConfigWriteReceipt,
  ExistingClientConfigFile,
  VerifiedClientName,
} from "./types.js";

export interface FileClientConfigStore {
  resolveDefaultConfigPath(client: VerifiedClientName): Result<string, ConfigStoreError>;
  readConfigFile(configPath: string): Result<ExistingClientConfigFile | null, ConfigStoreError>;
  backupAndWriteAtomically(
    configPath: string,
    content: string,
  ): Result<ConfigWriteReceipt, ConfigStoreError>;
}

function cleanupTempFile(tempPath: string): void {
  try {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
  } catch {
    // Best-effort cleanup must not hide the primary write error.
  }
}

function readExistingConfigFile(
  configPath: string,
): Result<ExistingClientConfigFile | null, ConfigStoreError> {
  const resolvedPath = path.resolve(configPath);
  if (!fs.existsSync(resolvedPath)) {
    return ok(null);
  }

  try {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return err({
        code: "CONFIG_READ_ERROR",
        message: `Config path '${resolvedPath}' is a directory, expected a JSON file.`,
      });
    }
    const content = fs.readFileSync(resolvedPath, "utf8");
    return ok({ resolvedPath, content });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown read failure.";
    return err({
      code: "CONFIG_READ_ERROR",
      message: `Failed to read config file '${resolvedPath}': ${detail}`,
    });
  }
}

function createBackupIfExists(resolvedPath: string): Result<string | undefined, ConfigStoreError> {
  if (!fs.existsSync(resolvedPath)) {
    return ok(undefined);
  }

  try {
    const stat = fs.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return err({
        code: "CONFIG_WRITE_ERROR",
        message: `Config path '${resolvedPath}' is a directory, expected a JSON file.`,
      });
    }

    const parentDir = path.dirname(resolvedPath);
    const baseName = path.basename(resolvedPath);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const nonce = crypto.randomBytes(4).toString("hex");
    const backupPath = path.join(parentDir, `${baseName}.bak.${timestamp}.${nonce}`);
    fs.copyFileSync(resolvedPath, backupPath, fs.constants.COPYFILE_EXCL);
    return ok(backupPath);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown backup failure.";
    return err({
      code: "CONFIG_BACKUP_ERROR",
      message: `Failed to back up existing config file '${resolvedPath}': ${detail}`,
    });
  }
}

function writeAtomicallyWithBackup(
  configPath: string,
  content: string,
): Result<ConfigWriteReceipt, ConfigStoreError> {
  const resolvedPath = path.resolve(configPath);
  const parentDir = path.dirname(resolvedPath);
  const baseName = path.basename(resolvedPath);

  try {
    fs.mkdirSync(parentDir, { recursive: true });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown directory creation failure.";
    return err({
      code: "CONFIG_WRITE_ERROR",
      message: `Failed to create parent directory for '${resolvedPath}': ${detail}`,
    });
  }

  const backupResult = createBackupIfExists(resolvedPath);
  if (!backupResult.ok) {
    return backupResult;
  }

  const nonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(parentDir, `.${baseName}.${nonce}.refact-tmp`);
  try {
    fs.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
    fs.renameSync(tempPath, resolvedPath);
    return ok(
      backupResult.value !== undefined
        ? { resolvedPath, backupPath: backupResult.value }
        : { resolvedPath },
    );
  } catch (error: unknown) {
    cleanupTempFile(tempPath);
    const detail = error instanceof Error ? error.message : "Unknown write failure.";
    return err({
      code: "CONFIG_WRITE_ERROR",
      message: `Failed to atomically write config file '${resolvedPath}': ${detail}`,
    });
  }
}

export function createFileClientConfigStore(
  environment: ClientPathEnvironment = {},
): FileClientConfigStore {
  return {
    resolveDefaultConfigPath: (client) => resolveVerifiedClientConfigPath(client, environment),
    readConfigFile: (configPath) => readExistingConfigFile(configPath),
    backupAndWriteAtomically: (configPath, content) =>
      writeAtomicallyWithBackup(configPath, content),
  };
}
