import { parse as parseToml } from "smol-toml";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { scanTomlTableSections } from "./tomlSectionScanner.js";
import type { TomlSectionSpan } from "./tomlSectionScanner.js";
import type {
  ClientConfigServerEntry,
  TomlConfigMergeError,
  TomlConfigMergePlan,
} from "./types.js";

const BARE_TOML_KEY = /^[A-Za-z0-9_-]+$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDeepEqualToml(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => isDeepEqualToml(item, right[index]))
    );
  }
  if (isPlainRecord(left) && isPlainRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(right, key) &&
          isDeepEqualToml(left[key], right[key]),
      )
    );
  }
  return false;
}

export function formatTomlKeySegment(key: string): string {
  return BARE_TOML_KEY.test(key) ? key : JSON.stringify(key);
}

export function formatCodexMcpServerBlock(
  serverName: string,
  serverEntry: ClientConfigServerEntry,
  eol = "\n",
): string {
  const encodedKey = formatTomlKeySegment(serverName);
  const encodedCommand = JSON.stringify(serverEntry.command);
  const encodedArgs = serverEntry.args.map((arg) => JSON.stringify(arg)).join(", ");
  return [
    `[mcp_servers.${encodedKey}]`,
    `command = ${encodedCommand}`,
    `args = [${encodedArgs}]`,
  ].join(eol);
}

function detectEol(rawContent: string): string {
  return rawContent.includes("\r\n") ? "\r\n" : "\n";
}

function verifyMergedToml(
  candidate: string,
  originalParsed: Record<string, unknown>,
  serverName: string,
  serverEntry: ClientConfigServerEntry,
): Result<string, TomlConfigMergeError> {
  let candidateParsed: Record<string, unknown>;
  try {
    const parsed = parseToml(candidate);
    if (!isPlainRecord(parsed)) {
      return err({
        code: "UNSUPPORTED_CONFIG_SCHEMA",
        message: "Merged TOML document is not a valid top-level table.",
      });
    }
    candidateParsed = parsed;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "TOML syntax error.";
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: `Existing TOML structure cannot be safely updated without breaking TOML syntax (${detail}). Apply the manual TOML snippet instead.`,
    });
  }

  const expectedEntry = { command: serverEntry.command, args: [...serverEntry.args] };
  const candidateServers = candidateParsed["mcp_servers"];
  if (!isPlainRecord(candidateServers) || !isDeepEqualToml(candidateServers[serverName], expectedEntry)) {
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: `Merged TOML verification failed for mcp_servers.${serverName}; refusing to write.`,
    });
  }

  const originalServers = isPlainRecord(originalParsed["mcp_servers"])
    ? originalParsed["mcp_servers"]
    : {};
  const expectedServers = { ...originalServers, [serverName]: expectedEntry };
  const expectedDoc = { ...originalParsed, mcp_servers: expectedServers };
  if (!isDeepEqualToml(candidateParsed, expectedDoc)) {
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: "Merged TOML did not preserve all unrelated fields and servers verbatim; refusing to write.",
    });
  }

  return ok(candidate);
}

function appendTomlServerSection(
  rawContent: string,
  serverName: string,
  serverEntry: ClientConfigServerEntry,
  eol: string,
): string {
  const block = formatCodexMcpServerBlock(serverName, serverEntry, eol);
  if (rawContent.trim().length === 0) {
    const prefix =
      rawContent.length > 0 && !rawContent.endsWith("\n") ? `${rawContent}${eol}` : rawContent;
    return `${prefix}${block}${eol}`;
  }
  const normalizedTail = rawContent.endsWith("\n") ? rawContent : `${rawContent}${eol}`;
  const separator = normalizedTail.endsWith(`${eol}${eol}`) ? "" : eol;
  return `${normalizedTail}${separator}${block}${eol}`;
}

function replaceExistingTomlServerSections(
  rawContent: string,
  serverName: string,
  serverEntry: ClientConfigServerEntry,
  eol: string,
): Result<string, TomlConfigMergeError> {
  const lines = rawContent.split(/\r?\n/);
  const sections = scanTomlTableSections(lines);
  const matching = sections.filter(
    (section) =>
      section.pathSegments.length >= 2 &&
      section.pathSegments[0] === "mcp_servers" &&
      section.pathSegments[1] === serverName,
  );
  if (matching.length === 0) {
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: `Existing mcp_servers.${serverName} uses inline or dotted TOML syntax that cannot be overwritten safely without risking surrounding comments; update it manually.`,
    });
  }

  const replacementLines = formatCodexMcpServerBlock(serverName, serverEntry, eol).split(eol);
  const firstMatch = matching[0] as TomlSectionSpan;
  const outputLines: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const matchedSection = matching.find(
      (section) => i >= section.headerLineIndex && i <= section.contentEndLineIndex,
    );
    if (matchedSection === undefined) {
      outputLines.push(lines[i] ?? "");
      continue;
    }
    if (matchedSection === firstMatch && i === firstMatch.headerLineIndex) {
      outputLines.push(...replacementLines);
    }
  }

  const joined = outputLines.join(eol);
  return ok(joined.endsWith(eol) ? joined : `${joined}${eol}`);
}

function parseStrictCodexToml(
  rawContent: string,
): Result<Record<string, unknown>, TomlConfigMergeError> {
  let parsed: unknown;
  try {
    parsed = parseToml(rawContent);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Syntax error.";
    return err({
      code: "INVALID_TOML",
      message: `Config file is not valid TOML: ${detail}`,
    });
  }

  if (!isPlainRecord(parsed)) {
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: "Top-level TOML document must be a table.",
    });
  }

  const rawServers = parsed["mcp_servers"];
  if (rawServers !== undefined && !isPlainRecord(rawServers)) {
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: "Existing 'mcp_servers' field in TOML config must be a table.",
    });
  }

  return ok(parsed);
}

export function planSafeTomlConfigMerge(
  rawContent: string | null,
  serverName: string,
  serverEntry: ClientConfigServerEntry,
  overwriteExisting: boolean,
): Result<TomlConfigMergePlan, TomlConfigMergeError> {
  if (rawContent === null) {
    const created = `${formatCodexMcpServerBlock(serverName, serverEntry, "\n")}\n`;
    return ok({
      action: "create",
      mergedContent: created,
      preservedServerCount: 0,
    });
  }

  const parsedResult = parseStrictCodexToml(rawContent);
  if (!parsedResult.ok) {
    return parsedResult;
  }

  const doc = parsedResult.value;
  const existingServers = isPlainRecord(doc["mcp_servers"]) ? doc["mcp_servers"] : {};
  const hasExistingEntry = Object.prototype.hasOwnProperty.call(existingServers, serverName);
  const preservedServerCount = Object.keys(existingServers).filter((k) => k !== serverName).length;
  const expectedEntry = { command: serverEntry.command, args: [...serverEntry.args] };

  if (hasExistingEntry) {
    const existingEntry = existingServers[serverName];
    if (isDeepEqualToml(existingEntry, expectedEntry)) {
      return ok({ action: "none", preservedServerCount });
    }
    if (!overwriteExisting) {
      return err({
        code: "EXISTING_ENTRY_CONFLICT",
        message: `Entry [mcp_servers.${formatTomlKeySegment(serverName)}] already exists with a different configuration. Re-run with --overwrite-existing to replace it, or merge manually.`,
        diff: {
          existingJson: JSON.stringify(existingEntry, null, 2),
          plannedJson: JSON.stringify(expectedEntry, null, 2),
        },
      });
    }
  }

  const eol = detectEol(rawContent);
  const candidateResult = hasExistingEntry
    ? replaceExistingTomlServerSections(rawContent, serverName, serverEntry, eol)
    : ok(appendTomlServerSection(rawContent, serverName, serverEntry, eol));
  if (!candidateResult.ok) {
    return candidateResult;
  }

  const verified = verifyMergedToml(candidateResult.value, doc, serverName, serverEntry);
  if (!verified.ok) {
    return verified;
  }

  return ok({
    action: hasExistingEntry ? "overwrite" : "add",
    mergedContent: verified.value,
    preservedServerCount,
  });
}
