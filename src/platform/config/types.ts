export type VerifiedClientName = "claude" | "cursor";

export type ConfigStoreErrorCode =
  | "DEFAULT_PATH_UNAVAILABLE"
  | "CONFIG_READ_ERROR"
  | "CONFIG_BACKUP_ERROR"
  | "CONFIG_WRITE_ERROR";

export interface ConfigStoreError {
  readonly code: ConfigStoreErrorCode;
  readonly message: string;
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
