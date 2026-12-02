import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { McpServerConfigEntry, SetupEntryDiff } from "./types.js";

export interface JsoncFeatureReport {
  readonly hasLineComment: boolean;
  readonly hasBlockComment: boolean;
  readonly hasTrailingComma: boolean;
}

export type JsonMergeErrorCode =
  | "JSONC_UNSUPPORTED"
  | "INVALID_JSON"
  | "UNSUPPORTED_CONFIG_SCHEMA"
  | "EXISTING_ENTRY_CONFLICT";

export interface JsonMergeError {
  readonly code: JsonMergeErrorCode;
  readonly message: string;
  readonly diff?: SetupEntryDiff;
}

export interface JsonMergePlan {
  readonly action: "create" | "add" | "overwrite" | "none";
  readonly mergedContent?: string;
  readonly preservedServerCount: number;
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function findNextNonWhitespace(text: string, startIndex: number): string | undefined {
  for (let i = startIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== undefined && !isWhitespace(ch)) {
      return ch;
    }
  }
  return undefined;
}

function advancePastLineComment(text: string, startIndex: number): number {
  let i = startIndex + 2;
  while (i < text.length && text[i] !== "\n") {
    i += 1;
  }
  return i;
}

function advancePastBlockComment(text: string, startIndex: number): number {
  let i = startIndex + 2;
  while (i + 1 < text.length) {
    if (text[i] === "*" && text[i + 1] === "/") {
      return i + 1;
    }
    i += 1;
  }
  return text.length;
}

function advancePastJsonString(text: string, openQuoteIndex: number): number {
  let i = openQuoteIndex + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return i;
    }
    i += 1;
  }
  return text.length;
}

export function detectJsoncFeatures(rawContent: string): JsoncFeatureReport {
  let hasLineComment = false;
  let hasBlockComment = false;
  let hasTrailingComma = false;

  for (let i = 0; i < rawContent.length; i += 1) {
    const ch = rawContent[i];
    const next = rawContent[i + 1];

    if (ch === '"') {
      i = advancePastJsonString(rawContent, i);
      continue;
    }
    if (ch === "/" && next === "/") {
      hasLineComment = true;
      i = advancePastLineComment(rawContent, i);
      continue;
    }
    if (ch === "/" && next === "*") {
      hasBlockComment = true;
      i = advancePastBlockComment(rawContent, i);
      continue;
    }
    if (ch === ",") {
      const following = findNextNonWhitespace(rawContent, i + 1);
      if (following === "}" || following === "]") {
        hasTrailingComma = true;
      }
    }
  }

  return { hasLineComment, hasBlockComment, hasTrailingComma };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDeepEqualJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => isDeepEqualJson(item, right[index]))
    );
  }
  if (isPlainRecord(left) && isPlainRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) {
      return false;
    }
    return leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        isDeepEqualJson(left[key], right[key]),
    );
  }
  return false;
}

function describeJsoncFeatures(report: JsoncFeatureReport): string {
  const parts: string[] = [];
  if (report.hasLineComment || report.hasBlockComment) {
    parts.push("comments");
  }
  if (report.hasTrailingComma) {
    parts.push("trailing commas");
  }
  return parts.join(" and ");
}

function parseStrictConfigObject(
  rawContent: string,
): Result<Record<string, unknown>, JsonMergeError> {
  if (rawContent.trim().length === 0) {
    return err({
      code: "INVALID_JSON",
      message: "Config file is empty and cannot be parsed as a JSON object.",
    });
  }

  const jsonc = detectJsoncFeatures(rawContent);
  if (jsonc.hasLineComment || jsonc.hasBlockComment || jsonc.hasTrailingComma) {
    return err({
      code: "JSONC_UNSUPPORTED",
      message: `Refusing to overwrite JSONC file containing ${describeJsoncFeatures(jsonc)}; automatic JSON serialization would strip comments or formatting.`,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Syntax error.";
    return err({
      code: "INVALID_JSON",
      message: `Config file is not valid JSON: ${detail}`,
    });
  }

  if (!isPlainRecord(parsed)) {
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: "Top-level JSON value must be a plain object.",
    });
  }

  const rawServers = parsed["mcpServers"];
  if (rawServers !== undefined && !isPlainRecord(rawServers)) {
    return err({
      code: "UNSUPPORTED_CONFIG_SCHEMA",
      message: "Existing 'mcpServers' field must be a JSON object.",
    });
  }

  return ok(parsed);
}

function serializeConfig(config: Record<string, unknown>): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

export function planSafeClientConfigMerge(
  rawContent: string | null,
  serverName: string,
  serverEntry: McpServerConfigEntry,
  overwriteExisting: boolean,
): Result<JsonMergePlan, JsonMergeError> {
  if (rawContent === null) {
    const created: Record<string, unknown> = {
      mcpServers: {
        [serverName]: serverEntry,
      },
    };
    return ok({
      action: "create",
      mergedContent: serializeConfig(created),
      preservedServerCount: 0,
    });
  }

  const parsedResult = parseStrictConfigObject(rawContent);
  if (!parsedResult.ok) {
    return parsedResult;
  }

  const root = parsedResult.value;
  const existingServers: Record<string, unknown> = isPlainRecord(root["mcpServers"])
    ? root["mcpServers"]
    : {};
  const hasExistingEntry = Object.prototype.hasOwnProperty.call(existingServers, serverName);
  const preservedServerCount = Object.keys(existingServers).filter((k) => k !== serverName).length;

  if (hasExistingEntry) {
    const existingEntry = existingServers[serverName];
    if (isDeepEqualJson(existingEntry, serverEntry)) {
      return ok({ action: "none", preservedServerCount });
    }
    if (!overwriteExisting) {
      return err({
        code: "EXISTING_ENTRY_CONFLICT",
        message: `Entry mcpServers["${serverName}"] already exists with a different configuration. Re-run with --overwrite-existing to replace it, or merge manually.`,
        diff: {
          existingJson: JSON.stringify(existingEntry, null, 2),
          plannedJson: JSON.stringify(serverEntry, null, 2),
        },
      });
    }
  }

  const merged: Record<string, unknown> = {
    ...root,
    mcpServers: {
      ...existingServers,
      [serverName]: serverEntry,
    },
  };

  return ok({
    action: hasExistingEntry ? "overwrite" : "add",
    mergedContent: serializeConfig(merged),
    preservedServerCount,
  });
}
