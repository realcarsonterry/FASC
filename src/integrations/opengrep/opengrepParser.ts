import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import {
  collectBoundaryNormalizedEntries,
  normalizeCliPathToWorkspace,
  parseJsonDocumentSafely,
} from "../../platform/process/cliProbePrimitives.js";
import type {
  ExternalDiagnosticItem,
  ExternalDiagnosticSeverity,
} from "../../languages/contracts/public.js";

function mapSecuritySeverity(raw: unknown): ExternalDiagnosticSeverity {
  if (typeof raw !== "string") return "warning";
  const upper = raw.toUpperCase();
  if (upper === "ERROR" || upper === "CRITICAL" || upper === "HIGH") return "error";
  if (upper === "INFO" || upper === "LOW") return "info";
  return "warning";
}

function parseOpengrepEntry(
  tool: "opengrep" | "semgrep",
  raw: unknown,
  boundary: WorkspaceBoundary,
  workspaceRootAbs: string,
): { readonly item: ExternalDiagnosticItem | null; readonly droppedOutside: boolean } {
  if (typeof raw !== "object" || raw === null) return { item: null, droppedOutside: false };
  const entry = raw as Record<string, unknown>;
  const rawPath = typeof entry["path"] === "string" ? entry["path"] : "";
  if (rawPath.length === 0) return { item: null, droppedOutside: false };
  const wsFile = normalizeCliPathToWorkspace(boundary, workspaceRootAbs, rawPath);
  if (wsFile === null) return { item: null, droppedOutside: true };
  const start = (entry["start"] as Record<string, unknown> | undefined) ?? {};
  const extra = (entry["extra"] as Record<string, unknown> | undefined) ?? {};
  const line = typeof start["line"] === "number" && start["line"] >= 1 ? start["line"] : 1;
  const col = typeof start["col"] === "number" && start["col"] >= 1 ? start["col"] : undefined;
  const ruleId = typeof entry["check_id"] === "string" ? entry["check_id"] : "security_rule";
  const message = typeof extra["message"] === "string" ? extra["message"] : ruleId;
  return {
    droppedOutside: false,
    item: {
      tool,
      category: "security",
      ruleId,
      severity: mapSecuritySeverity(extra["severity"]),
      file: wsFile,
      line,
      ...(col !== undefined ? { column: col } : {}),
      message,
    },
  };
}

export function parseOpengrepJsonOutput(
  tool: "opengrep" | "semgrep",
  stdout: string,
  workspaceRootAbs: string,
): { readonly items: readonly ExternalDiagnosticItem[]; readonly limitations: readonly string[] } {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok) {
    return { items: [], limitations: [`${tool} returned malformed JSON output; security findings skipped.`] };
  }
  if (json.value === null) return { items: [], limitations: [] };
  if (typeof json.value !== "object" || Array.isArray(json.value)) {
    return { items: [], limitations: [`${tool} JSON output root was not an object.`] };
  }
  const results = (json.value as Record<string, unknown>)["results"];
  if (!Array.isArray(results)) return { items: [], limitations: [] };
  return collectBoundaryNormalizedEntries({
    rawEntries: results,
    workspaceRootAbs,
    toolLabel: tool,
    mapEntry: (raw, boundary) => parseOpengrepEntry(tool, raw, boundary, workspaceRootAbs),
  });
}
