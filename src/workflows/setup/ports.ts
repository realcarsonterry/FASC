import type { Result } from "../../shared/result.js";
import type {
  McpServerConfigEntry,
  SetupEntryDiff,
  VerifiedSetupClient,
} from "./types.js";

export type ClientConfigStoreErrorCode =
  | "DEFAULT_PATH_UNAVAILABLE"
  | "CONFIG_READ_ERROR"
  | "CONFIG_BACKUP_ERROR"
  | "CONFIG_WRITE_ERROR";

export interface ClientConfigStoreError {
  readonly code: ClientConfigStoreErrorCode;
  readonly message: string;
  readonly backupPath?: string;
  readonly recoveredFromBackup?: boolean;
}

export type TomlMergePortErrorCode =
  | "INVALID_TOML"
  | "UNSUPPORTED_CONFIG_SCHEMA"
  | "EXISTING_ENTRY_CONFLICT";

export interface TomlMergePortError {
  readonly code: TomlMergePortErrorCode;
  readonly message: string;
  readonly diff?: SetupEntryDiff;
}

export interface TomlMergePortPlan {
  readonly action: "create" | "add" | "overwrite" | "none";
  readonly mergedContent?: string;
  readonly preservedServerCount: number;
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
  planTomlConfigMerge?(
    rawContent: string | null,
    serverName: string,
    serverEntry: McpServerConfigEntry,
    overwriteExisting: boolean,
  ): Result<TomlMergePortPlan, TomlMergePortError>;
  backupAndWriteAtomically(
    configPath: string,
    content: string,
  ): Result<StoredConfigWriteReceipt, ClientConfigStoreError>;
}
