import { err } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { planSafeClientConfigMerge } from "./jsonMerge.js";
import type { ClientConfigStorePort } from "./ports.js";
import {
  DEFAULT_MCP_SERVER_ENTRY,
  DEFAULT_MCP_SERVER_NAME,
  VERIFIED_SETUP_CLIENTS,
} from "./types.js";
import type {
  McpServerConfigEntry,
  SetupClientInput,
  SetupClientReport,
  SetupItemError,
  SetupOverallStatus,
  SetupStatusCounts,
  SetupTargetItemResult,
  SetupTargetRequest,
  VerifiedSetupClient,
} from "./types.js";

const BARE_TOML_KEY = /^[A-Za-z0-9_-]+$/;

interface ConfigMergePlan {
  readonly action: "create" | "add" | "overwrite" | "none";
  readonly mergedContent?: string;
  readonly preservedServerCount: number;
}

function isVerifiedClient(name: string): name is VerifiedSetupClient {
  return (VERIFIED_SETUP_CLIENTS as readonly string[]).includes(name);
}

function isTomlClient(client: string): boolean {
  return client === "codex";
}

function formatServerLabel(client: string, serverName: string): string {
  if (isTomlClient(client)) {
    const key = BARE_TOML_KEY.test(serverName) ? serverName : JSON.stringify(serverName);
    return `[mcp_servers.${key}]`;
  }
  return `mcpServers["${serverName}"]`;
}

function buildManualInstructions(
  client: string,
  serverName: string,
  serverEntry: McpServerConfigEntry,
  configPath?: string,
): string {
  if (isTomlClient(client)) {
    const encodedKey = BARE_TOML_KEY.test(serverName) ? serverName : JSON.stringify(serverName);
    const encodedArgs = serverEntry.args.map((arg) => JSON.stringify(arg)).join(", ");
    const snippet = [
      `[mcp_servers.${encodedKey}]`,
      `command = ${JSON.stringify(serverEntry.command)}`,
      `args = [${encodedArgs}]`,
    ].join("\n");
    const locationHint =
      configPath !== undefined
        ? `Add or merge this TOML table into '${configPath}':`
        : "Add or merge this TOML table into your Codex config.toml file (or re-run with --config-path <path>):";
    return `${locationHint}\n${snippet}`;
  }

  const snippet = JSON.stringify(
    {
      mcpServers: {
        [serverName]: serverEntry,
      },
    },
    null,
    2,
  );
  const locationHint =
    configPath !== undefined
      ? `Add or merge this entry into '${configPath}':`
      : "Add or merge this entry into your MCP client JSON config file (or re-run with --config-path <path>):";
  return `${locationHint}\n${snippet}`;
}

function buildFailedItem(
  client: string,
  error: SetupItemError,
  serverName: string,
  serverEntry: McpServerConfigEntry,
  configPath?: string,
): SetupTargetItemResult {
  return {
    client,
    ...(configPath !== undefined ? { configPath } : {}),
    status: "failed",
    action: "none",
    summary: `[${error.code}] ${error.message}`,
    ...(error.backupPath !== undefined ? { backupPath: error.backupPath } : {}),
    error,
    manualInstructions: buildManualInstructions(client, serverName, serverEntry, configPath),
  };
}

function resolveTargetPath(
  store: ClientConfigStorePort,
  target: SetupTargetRequest,
  serverName: string,
  serverEntry: McpServerConfigEntry,
):
  | { readonly ok: true; readonly client: VerifiedSetupClient; readonly configPath: string }
  | { readonly ok: false; readonly item: SetupTargetItemResult } {
  const normalizedClient = target.client.trim().toLowerCase();
  if (!isVerifiedClient(normalizedClient)) {
    return {
      ok: false,
      item: buildFailedItem(
        target.client,
        {
          code: "UNSUPPORTED_CLIENT",
          message: `Client '${target.client}' is not in the verified client list (${VERIFIED_SETUP_CLIENTS.join(", ")}). Automatic writes are refused for unverified client formats.`,
        },
        serverName,
        serverEntry,
        target.configPath,
      ),
    };
  }

  if (target.configPath !== undefined) {
    return { ok: true, client: normalizedClient, configPath: target.configPath };
  }

  const resolved = store.resolveDefaultConfigPath(normalizedClient);
  if (!resolved.ok) {
    return {
      ok: false,
      item: buildFailedItem(normalizedClient, resolved.error, serverName, serverEntry),
    };
  }
  return { ok: true, client: normalizedClient, configPath: resolved.value };
}

function describePlannedAction(
  client: string,
  action: "create" | "add" | "overwrite",
  serverName: string,
  preservedServerCount: number,
): string {
  const label = formatServerLabel(client, serverName);
  if (action === "create") {
    return `Dry-run: would create config file with ${label} (zero files written).`;
  }
  if (action === "overwrite") {
    return `Dry-run: would back up existing config and overwrite ${label} while preserving ${preservedServerCount} other server(s) (zero files written).`;
  }
  return `Dry-run: would back up existing config and add ${label} while preserving ${preservedServerCount} other server(s) (zero files written).`;
}

function describeWrittenAction(
  client: string,
  action: "create" | "add" | "overwrite",
  serverName: string,
  preservedServerCount: number,
  backupPath?: string,
): string {
  const label = formatServerLabel(client, serverName);
  const backupNote = backupPath !== undefined ? ` Backup created at '${backupPath}'.` : "";
  if (action === "create") {
    return `Created config file with ${label}.${backupNote}`;
  }
  if (action === "overwrite") {
    return `Overwrote ${label} while preserving ${preservedServerCount} other server(s).${backupNote}`;
  }
  return `Added ${label} while preserving ${preservedServerCount} other server(s).${backupNote}`;
}

function planClientConfigMerge(
  store: ClientConfigStorePort,
  client: VerifiedSetupClient,
  rawContent: string | null,
  serverName: string,
  serverEntry: McpServerConfigEntry,
  overwriteExisting: boolean,
): Result<ConfigMergePlan, SetupItemError> {
  // Never pass non-JSON client configs (such as Codex TOML) to jsonMerge.ts.
  if (client === "codex") {
    if (store.planTomlConfigMerge === undefined) {
      return err({
        code: "UNSUPPORTED_CONFIG_SCHEMA",
        message: "TOML config merge handler is not configured for Codex.",
      });
    }
    return store.planTomlConfigMerge(rawContent, serverName, serverEntry, overwriteExisting);
  }

  return planSafeClientConfigMerge(rawContent, serverName, serverEntry, overwriteExisting);
}

function applyMergePlan(
  store: ClientConfigStorePort,
  client: VerifiedSetupClient,
  effectivePath: string,
  plan: ConfigMergePlan,
  options: {
    readonly dryRun: boolean;
    readonly serverName: string;
    readonly serverEntry: McpServerConfigEntry;
  },
): SetupTargetItemResult {
  if (plan.action === "none" || plan.mergedContent === undefined) {
    const label = formatServerLabel(client, options.serverName);
    return {
      client,
      configPath: effectivePath,
      status: "skipped",
      action: "none",
      preservedServerCount: plan.preservedServerCount,
      summary: `Already configured: ${label} matches expected entry (no changes made).`,
    };
  }

  if (options.dryRun) {
    return {
      client,
      configPath: effectivePath,
      status: "planned",
      action: plan.action,
      preservedServerCount: plan.preservedServerCount,
      summary: describePlannedAction(
        client,
        plan.action,
        options.serverName,
        plan.preservedServerCount,
      ),
    };
  }

  const writeResult = store.backupAndWriteAtomically(effectivePath, plan.mergedContent);
  if (!writeResult.ok) {
    return buildFailedItem(
      client,
      writeResult.error,
      options.serverName,
      options.serverEntry,
      effectivePath,
    );
  }

  return {
    client,
    configPath: writeResult.value.resolvedPath,
    status: "written",
    action: plan.action,
    preservedServerCount: plan.preservedServerCount,
    ...(writeResult.value.backupPath !== undefined
      ? { backupPath: writeResult.value.backupPath }
      : {}),
    summary: describeWrittenAction(
      client,
      plan.action,
      options.serverName,
      plan.preservedServerCount,
      writeResult.value.backupPath,
    ),
  };
}

function processSingleTarget(
  store: ClientConfigStorePort,
  target: SetupTargetRequest,
  options: {
    readonly dryRun: boolean;
    readonly overwriteExisting: boolean;
    readonly serverName: string;
    readonly serverEntry: McpServerConfigEntry;
  },
): SetupTargetItemResult {
  const pathResult = resolveTargetPath(store, target, options.serverName, options.serverEntry);
  if (!pathResult.ok) {
    return pathResult.item;
  }

  const { client } = pathResult;
  const readResult = store.readConfigFile(pathResult.configPath);
  if (!readResult.ok) {
    return buildFailedItem(
      client,
      readResult.error,
      options.serverName,
      options.serverEntry,
      pathResult.configPath,
    );
  }

  const effectivePath = readResult.value?.resolvedPath ?? pathResult.configPath;
  const mergeResult = planClientConfigMerge(
    store,
    client,
    readResult.value?.content ?? null,
    options.serverName,
    options.serverEntry,
    options.overwriteExisting,
  );
  if (!mergeResult.ok) {
    return buildFailedItem(
      client,
      mergeResult.error,
      options.serverName,
      options.serverEntry,
      effectivePath,
    );
  }

  return applyMergePlan(store, client, effectivePath, mergeResult.value, options);
}

function summarizeCounts(items: readonly SetupTargetItemResult[]): SetupStatusCounts {
  let planned = 0;
  let written = 0;
  let skipped = 0;
  let failed = 0;
  for (const item of items) {
    if (item.status === "planned") planned += 1;
    else if (item.status === "written") written += 1;
    else if (item.status === "skipped") skipped += 1;
    else failed += 1;
  }
  return { planned, written, skipped, failed };
}

function deriveOverallStatus(
  counts: SetupStatusCounts,
  total: number,
  dryRun: boolean,
): SetupOverallStatus {
  if (counts.failed === 0) {
    return dryRun && counts.planned > 0 ? "planned" : "succeeded";
  }
  if (counts.failed === total) {
    return "failed";
  }
  return "partial_failure";
}

export function runSetupClient(
  store: ClientConfigStorePort,
  input: SetupClientInput,
): SetupClientReport {
  const serverName = input.serverName ?? DEFAULT_MCP_SERVER_NAME;
  const serverEntry = input.serverEntry ?? DEFAULT_MCP_SERVER_ENTRY;
  const overwriteExisting = input.overwriteExisting === true;

  const items = input.targets.map((target) =>
    processSingleTarget(store, target, {
      dryRun: input.dryRun,
      overwriteExisting,
      serverName,
      serverEntry,
    }),
  );

  const counts = summarizeCounts(items);
  return {
    schemaVersion: "1.0",
    dryRun: input.dryRun,
    overwriteExisting,
    serverName,
    serverEntry,
    overallStatus: deriveOverallStatus(counts, items.length, input.dryRun),
    counts,
    items,
  };
}
