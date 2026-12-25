import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { resolveVerifiedClientConfigPath } from "./clientPaths.js";
import { planSafeTomlConfigMerge } from "./tomlConfigMerge.js";
import type {
  ClientConfigServerEntry,
  ClientPathEnvironment,
  ConfigStoreError,
  ConfigWriteReceipt,
  ExistingClientConfigFile,
  TomlConfigMergeError,
  TomlConfigMergePlan,
  VerifiedClientName,
} from "./types.js";

export interface FileConfigStoreFsOps {
  readonly existsSync: (filePath: string) => boolean;
  readonly statSync: (filePath: string) => { readonly isDirectory: () => boolean };
  readonly readFileSync: (filePath: string, encoding: "utf8") => string;
  readonly mkdirSync: (dirPath: string, options: { readonly recursive: true }) => void;
  readonly copyFileSync: (src: string, dest: string, mode?: number) => void;
  readonly writeFileSync: (
    filePath: string,
    content: string,
    options: { readonly encoding: "utf8"; readonly flag: "wx" },
  ) => void;
  readonly renameSync: (oldPath: string, newPath: string) => void;
  readonly unlinkSync: (filePath: string) => void;
}

const DEFAULT_FS_OPS: FileConfigStoreFsOps = {
  existsSync: (filePath) => fs.existsSync(filePath),
  statSync: (filePath) => fs.statSync(filePath),
  readFileSync: (filePath, encoding) => fs.readFileSync(filePath, encoding),
  mkdirSync: (dirPath, options) => {
    fs.mkdirSync(dirPath, options);
  },
  copyFileSync: (src, dest, mode) => {
    if (mode !== undefined) {
      fs.copyFileSync(src, dest, mode);
    } else {
      fs.copyFileSync(src, dest);
    }
  },
  writeFileSync: (filePath, content, options) => {
    fs.writeFileSync(filePath, content, options);
  },
  renameSync: (oldPath, newPath) => {
    fs.renameSync(oldPath, newPath);
  },
  unlinkSync: (filePath) => {
    fs.unlinkSync(filePath);
  },
};

export interface FileClientConfigStore {
  resolveDefaultConfigPath(client: VerifiedClientName): Result<string, ConfigStoreError>;
  readConfigFile(configPath: string): Result<ExistingClientConfigFile | null, ConfigStoreError>;
  planTomlConfigMerge(
    rawContent: string | null,
    serverName: string,
    serverEntry: ClientConfigServerEntry,
    overwriteExisting: boolean,
  ): Result<TomlConfigMergePlan, TomlConfigMergeError>;
  backupAndWriteAtomically(
    configPath: string,
    content: string,
  ): Result<ConfigWriteReceipt, ConfigStoreError>;
}

function cleanupTempFile(fsOps: FileConfigStoreFsOps, tempPath: string): void {
  try {
    if (fsOps.existsSync(tempPath)) {
      fsOps.unlinkSync(tempPath);
    }
  } catch {
    // Best-effort cleanup must not hide the primary write error.
  }
}

function readExistingConfigFile(
  fsOps: FileConfigStoreFsOps,
  configPath: string,
): Result<ExistingClientConfigFile | null, ConfigStoreError> {
  const resolvedPath = path.resolve(configPath);
  if (!fsOps.existsSync(resolvedPath)) {
    return ok(null);
  }

  try {
    const stat = fsOps.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return err({
        code: "CONFIG_READ_ERROR",
        message: `Config path '${resolvedPath}' is a directory, expected a config file.`,
      });
    }
    const content = fsOps.readFileSync(resolvedPath, "utf8");
    return ok({ resolvedPath, content });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown read failure.";
    return err({
      code: "CONFIG_READ_ERROR",
      message: `Failed to read config file '${resolvedPath}': ${detail}`,
    });
  }
}

function createBackupIfExists(
  fsOps: FileConfigStoreFsOps,
  resolvedPath: string,
): Result<string | undefined, ConfigStoreError> {
  if (!fsOps.existsSync(resolvedPath)) {
    return ok(undefined);
  }

  try {
    const stat = fsOps.statSync(resolvedPath);
    if (stat.isDirectory()) {
      return err({
        code: "CONFIG_WRITE_ERROR",
        message: `Config path '${resolvedPath}' is a directory, expected a config file.`,
      });
    }

    const parentDir = path.dirname(resolvedPath);
    const baseName = path.basename(resolvedPath);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const nonce = crypto.randomBytes(4).toString("hex");
    const backupPath = path.join(parentDir, `${baseName}.bak.${timestamp}.${nonce}`);
    fsOps.copyFileSync(resolvedPath, backupPath, fs.constants.COPYFILE_EXCL);
    return ok(backupPath);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown backup failure.";
    return err({
      code: "CONFIG_BACKUP_ERROR",
      message: `Failed to back up existing config file '${resolvedPath}': ${detail}`,
    });
  }
}

function restoreBackupAfterWriteFailure(
  fsOps: FileConfigStoreFsOps,
  resolvedPath: string,
  backupPath: string,
): { readonly recovered: boolean; readonly note: string } {
  try {
    const backupContent = fsOps.readFileSync(backupPath, "utf8");
    const targetIntact =
      fsOps.existsSync(resolvedPath) &&
      fsOps.readFileSync(resolvedPath, "utf8") === backupContent;
    if (targetIntact) {
      return {
        recovered: true,
        note: `Original config verified intact (backup preserved at '${backupPath}').`,
      };
    }
    fsOps.copyFileSync(backupPath, resolvedPath);
    return {
      recovered: true,
      note: `Restored original config from backup '${backupPath}'.`,
    };
  } catch (restoreError: unknown) {
    const restoreDetail =
      restoreError instanceof Error ? restoreError.message : "Unknown restore failure.";
    return {
      recovered: false,
      note: `Automatic restore from backup '${backupPath}' failed (${restoreDetail}); restore manually from that backup file.`,
    };
  }
}

function writeAtomicallyWithBackup(
  fsOps: FileConfigStoreFsOps,
  configPath: string,
  content: string,
): Result<ConfigWriteReceipt, ConfigStoreError> {
  const resolvedPath = path.resolve(configPath);
  const parentDir = path.dirname(resolvedPath);
  const baseName = path.basename(resolvedPath);

  try {
    fsOps.mkdirSync(parentDir, { recursive: true });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown directory creation failure.";
    return err({
      code: "CONFIG_WRITE_ERROR",
      message: `Failed to create parent directory for '${resolvedPath}': ${detail}`,
    });
  }

  const backupResult = createBackupIfExists(fsOps, resolvedPath);
  if (!backupResult.ok) {
    return backupResult;
  }

  const nonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(parentDir, `.${baseName}.${nonce}.fasc-tmp`);
  try {
    fsOps.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
    fsOps.renameSync(tempPath, resolvedPath);
    return ok(
      backupResult.value !== undefined
        ? { resolvedPath, backupPath: backupResult.value }
        : { resolvedPath },
    );
  } catch (error: unknown) {
    cleanupTempFile(fsOps, tempPath);
    const detail = error instanceof Error ? error.message : "Unknown write failure.";
    if (backupResult.value !== undefined) {
      const recovery = restoreBackupAfterWriteFailure(fsOps, resolvedPath, backupResult.value);
      return err({
        code: "CONFIG_WRITE_ERROR",
        message: `Failed to atomically write config file '${resolvedPath}': ${detail}. ${recovery.note}`,
        backupPath: backupResult.value,
        recoveredFromBackup: recovery.recovered,
      });
    }
    return err({
      code: "CONFIG_WRITE_ERROR",
      message: `Failed to atomically write config file '${resolvedPath}': ${detail}`,
    });
  }
}

export function createFileClientConfigStore(
  environment: ClientPathEnvironment = {},
  fsOps: Partial<FileConfigStoreFsOps> = {},
): FileClientConfigStore {
  const ops: FileConfigStoreFsOps = { ...DEFAULT_FS_OPS, ...fsOps };
  return {
    resolveDefaultConfigPath: (client) => resolveVerifiedClientConfigPath(client, environment),
    readConfigFile: (configPath) => readExistingConfigFile(ops, configPath),
    planTomlConfigMerge: (rawContent, serverName, serverEntry, overwriteExisting) =>
      planSafeTomlConfigMerge(rawContent, serverName, serverEntry, overwriteExisting),
    backupAndWriteAtomically: (configPath, content) =>
      writeAtomicallyWithBackup(ops, configPath, content),
  };
}
