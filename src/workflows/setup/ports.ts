import type { Result } from "../../shared/result.js";
import type { VerifiedSetupClient } from "./types.js";

export type ClientConfigStoreErrorCode =
  | "DEFAULT_PATH_UNAVAILABLE"
  | "CONFIG_READ_ERROR"
  | "CONFIG_BACKUP_ERROR"
  | "CONFIG_WRITE_ERROR";

export interface ClientConfigStoreError {
  readonly code: ClientConfigStoreErrorCode;
  readonly message: string;
}

export interface StoredConfigFile {
  readonly resolvedPath: string;
  readonly content: string;
}

export interface StoredConfigWriteReceipt {
  readonly resolvedPath: string;
  readonly backupPath?: string;
}

export interface ClientConfigStorePort {
  resolveDefaultConfigPath(
    client: VerifiedSetupClient,
  ): Result<string, ClientConfigStoreError>;
  readConfigFile(
    configPath: string,
  ): Result<StoredConfigFile | null, ClientConfigStoreError>;
  backupAndWriteAtomically(
    configPath: string,
    content: string,
  ): Result<StoredConfigWriteReceipt, ClientConfigStoreError>;
}
