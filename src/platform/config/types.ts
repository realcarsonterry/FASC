export type VerifiedClientName = "claude" | "cursor" | "codex";

export type ClientConfigFormat = "json" | "toml";

export interface ClientConfigServerEntry {
  readonly command: string;
  readonly args: readonly string[];
}

export interface ClientConfigEntryDiff {
  readonly existingJson: string;
  readonly plannedJson: string;
}

export type ConfigStoreErrorCode =
  | "DEFAULT_PATH_UNAVAILABLE"
  | "CONFIG_READ_ERROR"
  | "CONFIG_BACKUP_ERROR"
  | "CONFIG_WRITE_ERROR";

export interface ConfigStoreError {
  readonly code: ConfigStoreErrorCode;
  readonly message: string;
  readonly backupPath?: string;
  readonly recoveredFromBackup?: boolean;
}

export type TomlConfigMergeErrorCode =
  | "INVALID_TOML"
  | "UNSUPPORTED_CONFIG_SCHEMA"
  | "EXISTING_ENTRY_CONFLICT";

export interface TomlConfigMergeError {
  readonly code: TomlConfigMergeErrorCode;
  readonly message: string;
  readonly diff?: ClientConfigEntryDiff;
}

export interface TomlConfigMergePlan {
  readonly action: "create" | "add" | "overwrite" | "none";
  readonly mergedContent?: string;
  readonly preservedServerCount: number;
}

export interface ExistingClientConfigFile {
  readonly resolvedPath: string;
  readonly content: string;
}

export interface ConfigWriteReceipt {
  readonly resolvedPath: string;
  readonly backupPath?: string;
}

export interface ClientPathEnvironment {
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}
