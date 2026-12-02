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

function isVerifiedClient(name: string): name is VerifiedSetupClient {
  return (VERIFIED_SETUP_CLIENTS as readonly string[]).includes(name);
}

function buildManualInstructions(
  serverName: string,
  serverEntry: McpServerConfigEntry,
  configPath?: string,
): string {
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
    error,
    manualInstructions: buildManualInstructions(serverName, serverEntry, configPath),
  };
}

function resolveTargetPath(
  store: ClientConfigStorePort,
  target: SetupTargetRequest,
  serverName: string,
  serverEntry: McpServerConfigEntry,
): { readonly ok: true; readonly configPath: string } | { readonly ok: false; readonly item: SetupTargetItemResult } {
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
    return { ok: true, configPath: target.configPath };
  }

  const resolved = store.resolveDefaultConfigPath(normalizedClient);
  if (!resolved.ok) {
    return {
      ok: false,
      item: buildFailedItem(
        normalizedClient,
        resolved.error,
        serverName,
        serverEntry,
      ),
    };
  }
  return { ok: true, configPath: resolved.value };
}

function describePlannedAction(
  action: "create" | "add" | "overwrite",
  serverName: string,
  preservedServerCount: number,
): string {
  if (action === "create") {
    return `Dry-run: would create config file with mcpServers["${serverName}"] (zero files written).`;
  }
  if (action === "overwrite") {
    return `Dry-run: would back up existing config and overwrite mcpServers["${serverName}"] while preserving ${preservedServerCount} other server(s) (zero files written).`;
  }
  return `Dry-run: would back up existing config and add mcpServers["${serverName}"] while preserving ${preservedServerCount} other server(s) (zero files written).`;
}

function describeWrittenAction(
  action: "create" | "add" | "overwrite",
  serverName: string,
  preservedServerCount: number,
  backupPath?: string,
): string {
  const backupNote = backupPath !== undefined ? ` Backup created at '${backupPath}'.` : "";
  if (action === "create") {
    return `Created config file with mcpServers["${serverName}"].${backupNote}`;
  }
  if (action === "overwrite") {
    return `Overwrote mcpServers["${serverName}"] while preserving ${preservedServerCount} other server(s).${backupNote}`;
  }
  return `Added mcpServers["${serverName}"] while preserving ${preservedServerCount} other server(s).${backupNote}`;
}

function applyMergePlan(
  store: ClientConfigStorePort,
  client: string,
  effectivePath: string,
  plan: {
    readonly action: "create" | "add" | "overwrite" | "none";
    readonly mergedContent?: string;
    readonly preservedServerCount: number;
  },
  options: {
    readonly dryRun: boolean;
    readonly serverName: string;
    readonly serverEntry: McpServerConfigEntry;
  },
): SetupTargetItemResult {
  if (plan.action === "none" || plan.mergedContent === undefined) {
    return {
      client,
      configPath: effectivePath,
      status: "skipped",
      action: "none",
      preservedServerCount: plan.preservedServerCount,
      summary: `Already configured: mcpServers["${options.serverName}"] matches expected entry (no changes made).`,
    };
  }

  if (options.dryRun) {
    return {
      client,
      configPath: effectivePath,
      status: "planned",
      action: plan.action,
      preservedServerCount: plan.preservedServerCount,
      summary: describePlannedAction(plan.action, options.serverName, plan.preservedServerCount),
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

  const client = target.client.trim().toLowerCase();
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
  const mergeResult = planSafeClientConfigMerge(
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
