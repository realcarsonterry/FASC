export const VERIFIED_SETUP_CLIENTS = ["claude", "cursor", "codex"] as const;
export type VerifiedSetupClient = (typeof VERIFIED_SETUP_CLIENTS)[number];
export type ClientId = VerifiedSetupClient;

export const DEFAULT_MCP_SERVER_NAME = "fasc";

export interface McpServerConfigEntry {
  readonly command: string;
  readonly args: readonly string[];
}

export const DEFAULT_MCP_SERVER_ENTRY: McpServerConfigEntry = {
  command: "npx",
  args: ["-y", "fasc", "serve"],
};

export type SetupErrorCode =
  | "UNSUPPORTED_CLIENT"
  | "DEFAULT_PATH_UNAVAILABLE"
  | "JSONC_UNSUPPORTED"
  | "INVALID_JSON"
  | "INVALID_TOML"
  | "UNSUPPORTED_CONFIG_SCHEMA"
  | "EXISTING_ENTRY_CONFLICT"
  | "CONFIG_READ_ERROR"
  | "CONFIG_BACKUP_ERROR"
  | "CONFIG_WRITE_ERROR";

export type SetupItemStatus = "planned" | "written" | "skipped" | "failed";
export type SetupChangeAction = "create" | "add" | "overwrite" | "none";
export type SetupOverallStatus = "planned" | "succeeded" | "partial_failure" | "failed";

export interface SetupTargetRequest {
  readonly client: string;
  readonly configPath?: string;
}

export interface SetupClientInput {
  readonly targets: readonly SetupTargetRequest[];
  readonly dryRun: boolean;
  readonly overwriteExisting?: boolean;
  readonly serverName?: string;
  readonly serverEntry?: McpServerConfigEntry;
}

export interface SetupEntryDiff {
  readonly existingJson: string;
  readonly plannedJson: string;
}

export interface SetupItemError {
  readonly code: SetupErrorCode;
  readonly message: string;
  readonly diff?: SetupEntryDiff;
  readonly backupPath?: string;
  readonly recoveredFromBackup?: boolean;
}

export interface SetupTargetItemResult {
  readonly client: string;
  readonly configPath?: string;
  readonly status: SetupItemStatus;
  readonly action: SetupChangeAction;
  readonly summary: string;
  readonly backupPath?: string;
  readonly preservedServerCount?: number;
  readonly error?: SetupItemError;
  readonly manualInstructions?: string;
}

export interface SetupStatusCounts {
  readonly planned: number;
  readonly written: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface SetupClientReport {
  readonly schemaVersion: "1.0";
  readonly dryRun: boolean;
  readonly overwriteExisting: boolean;
  readonly serverName: string;
  readonly serverEntry: McpServerConfigEntry;
  readonly overallStatus: SetupOverallStatus;
  readonly counts: SetupStatusCounts;
  readonly items: readonly SetupTargetItemResult[];
}
