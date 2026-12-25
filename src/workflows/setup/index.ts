export { detectJsoncFeatures, planSafeClientConfigMerge } from "./jsonMerge.js";
export type { JsoncFeatureReport, JsonMergeError, JsonMergeErrorCode, JsonMergePlan } from "./jsonMerge.js";
export type {
  ClientConfigStoreError,
  ClientConfigStoreErrorCode,
  ClientConfigStorePort,
  StoredConfigFile,
  StoredConfigWriteReceipt,
  TomlMergePortError,
  TomlMergePortErrorCode,
  TomlMergePortPlan,
} from "./ports.js";
export { runSetupClient } from "./setupClient.js";
export {
  DEFAULT_MCP_SERVER_ENTRY,
  DEFAULT_MCP_SERVER_NAME,
  VERIFIED_SETUP_CLIENTS,
} from "./types.js";
export type {
  ClientId,
  McpServerConfigEntry,
  SetupChangeAction,
  SetupClientInput,
  SetupClientReport,
  SetupEntryDiff,
  SetupErrorCode,
  SetupItemError,
  SetupItemStatus,
  SetupOverallStatus,
  SetupStatusCounts,
  SetupTargetItemResult,
  SetupTargetRequest,
  VerifiedSetupClient,
} from "./types.js";
