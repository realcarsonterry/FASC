import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ZodError } from "zod";
import type { McpLogger } from "./types.js";

const WINDOWS_ABS_PATH_PATTERN = /\b[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n]+\\)*[^\\/:*?"<>|\r\n]*/g;
const UNIX_ABS_PATH_PATTERN = /(?<![A-Za-z0-9._~-])\/(?:Users|home|tmp|var|etc|opt|private|mnt|root)(?:\/[^\s"'`),;]+)*/g;

export function sanitizeMcpMessage(message: string): string {
  const singleLine = message.replace(/\r?\n/g, " ").trim();
  const redactedWin = singleLine.replace(WINDOWS_ABS_PATH_PATTERN, "<redacted-path>");
  const redactedUnix = redactedWin.replace(UNIX_ABS_PATH_PATTERN, "<redacted-path>");
  if (redactedUnix.length > 500) {
    return `${redactedUnix.slice(0, 497)}...`;
  }
  return redactedUnix.length > 0 ? redactedUnix : "Tool execution failed.";
}

export function createStderrLogger(prefix = "refact-mcp"): McpLogger {
  const write = (level: "INFO" | "WARN" | "ERROR", message: string): void => {
    const safeMessage = sanitizeMcpMessage(message);
    process.stderr.write(`[${prefix}] ${level}: ${safeMessage}\n`);
  };
  return {
    info: (message) => write("INFO", message),
    warn: (message) => write("WARN", message),
    error: (message) => write("ERROR", message),
  };
}

export function formatToolSuccess(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload),
      },
    ],
  };
}

export function formatToolJsonError(payload: unknown): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(payload),
      },
    ],
  };
}

export function formatToolError(code: string, message: string): CallToolResult {
  return formatToolJsonError({
    schemaVersion: "1.0",
    ok: false,
    error: {
      code,
      message: sanitizeMcpMessage(message),
    },
  });
}

export function formatValidationError(error: ZodError): CallToolResult {
  const details = error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
  return formatToolError("INVALID_ARGUMENTS", details || "Invalid tool arguments.");
}

export function formatUnexpectedToolError(
  error: unknown,
  logger: McpLogger,
  toolName: string,
): CallToolResult {
  const rawMessage = error instanceof Error ? error.message : "Unexpected tool execution failure.";
  logger.error(`Tool '${toolName}' threw unexpectedly: ${rawMessage}`);
  return formatToolError("UNEXPECTED_TOOL_ERROR", rawMessage);
}
