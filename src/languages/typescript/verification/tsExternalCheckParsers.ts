import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  collectBoundaryNormalizedEntries,
  normalizeCliPathToWorkspace,
  parseJsonDocumentSafely,
} from "../../../platform/process/cliProbePrimitives.js";
import type {
  ExternalDiagnosticItem,
  ExternalDiagnosticSeverity,
} from "../../contracts/public.js";

function mapLintSeverity(raw: unknown): ExternalDiagnosticSeverity {
  if (typeof raw !== "string") return "warning";
  const lower = raw.toLowerCase();
  if (lower === "error" || lower === "fatal") return "error";
  if (lower === "info" || lower === "hint" || lower === "information") return "info";
  return "warning";
}

function extractRawFile(kind: "oxlint" | "biome", entry: Record<string, unknown>): string | null {
  if (kind === "oxlint") {
    return typeof entry["filename"] === "string" ? entry["filename"] : null;
  }
  const loc = entry["location"] as Record<string, unknown> | undefined;
  const pathObj = loc?.["path"] as Record<string, unknown> | undefined;
  return typeof pathObj?.["file"] === "string" ? pathObj["file"] : null;
}

function extractOxlintLocation(entry: Record<string, unknown>): { line: number; column?: number } {
  const labels = Array.isArray(entry["labels"]) ? entry["labels"] : [];
  const first = labels[0] as Record<string, unknown> | undefined;
  const span = first?.["span"] as Record<string, unknown> | undefined;
  const line = typeof span?.["line"] === "number" && span["line"] >= 1 ? span["line"] : 1;
  const col = typeof span?.["column"] === "number" && span["column"] >= 1 ? span["column"] : undefined;
  return col !== undefined ? { line, column: col } : { line };
}

function parseLintEntry(
  kind: "oxlint" | "biome",
  raw: unknown,
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
): { readonly item: ExternalDiagnosticItem | null; readonly droppedOutside: boolean } {
  if (typeof raw !== "object" || raw === null) return { item: null, droppedOutside: false };
  const entry = raw as Record<string, unknown>;
  const rawFile = extractRawFile(kind, entry);
  if (rawFile === null || rawFile.trim().length === 0) return { item: null, droppedOutside: false };
  const wsFile = normalizeCliPathToWorkspace(boundary, projectRootAbs, rawFile);
  if (wsFile === null) return { item: null, droppedOutside: true };
  const loc = kind === "oxlint" ? extractOxlintLocation(entry) : { line: 1 };
  const ruleId =
    typeof entry["code"] === "string"
      ? entry["code"]
      : typeof entry["category"] === "string"
        ? entry["category"]
        : "unknown_rule";
  const message =
    typeof entry["message"] === "string"
      ? entry["message"]
      : typeof entry["description"] === "string"
        ? entry["description"]
        : ruleId;
  return {
    droppedOutside: false,
    item: {
      tool: kind,
      category: "lint",
      ruleId,
      severity: mapLintSeverity(entry["severity"]),
      file: wsFile,
      line: loc.line,
      ...(loc.column !== undefined ? { column: loc.column } : {}),
      message,
    },
  };
}

export function parseTsLintJsonOutput(
  kind: "oxlint" | "biome",
  stdout: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
): { readonly items: readonly ExternalDiagnosticItem[]; readonly limitations: readonly string[] } {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok || json.value === null || typeof json.value !== "object" || Array.isArray(json.value)) {
    return { items: [], limitations: [`${kind} returned non-JSON or malformed output; diagnostics skipped.`] };
  }
  const rawList = (json.value as Record<string, unknown>)["diagnostics"];
  if (!Array.isArray(rawList)) return { items: [], limitations: [] };
  return collectBoundaryNormalizedEntries({
    rawEntries: rawList,
    workspaceRootAbs,
    toolLabel: kind,
    mapEntry: (raw, boundary) => parseLintEntry(kind, raw, boundary, projectRootAbs),
  });
}

function parseDepcruiseEntry(
  raw: unknown,
  boundary: WorkspaceBoundary,
  effectiveRoot: string,
): { readonly item: ExternalDiagnosticItem | null; readonly droppedOutside: boolean } {
  if (typeof raw !== "object" || raw === null) return { item: null, droppedOutside: false };
  const entry = raw as Record<string, unknown>;
  const fromRaw = typeof entry["from"] === "string" ? entry["from"] : "";
  if (fromRaw.length === 0) return { item: null, droppedOutside: false };
  const wsFrom = normalizeCliPathToWorkspace(boundary, effectiveRoot, fromRaw);
  if (wsFrom === null) return { item: null, droppedOutside: true };
  const toRaw = typeof entry["to"] === "string" ? entry["to"] : "";
  const ruleObj = (entry["rule"] as Record<string, unknown> | undefined) ?? {};
  const ruleId = typeof ruleObj["name"] === "string" ? ruleObj["name"] : "depcruise_rule";
  const comment =
    typeof entry["comment"] === "string" && entry["comment"].trim().length > 0
      ? ` (${entry["comment"].trim()})`
      : "";
  return {
    droppedOutside: false,
    item: {
      tool: "depcruise",
      category: "architecture_rule",
      ruleId,
      severity: mapLintSeverity(ruleObj["severity"]),
      file: wsFrom,
      line: 1,
      message: `${ruleId}: ${wsFrom} -> ${toRaw}${comment}`,
      fingerprintSeed: `${ruleId}|${wsFrom}->${toRaw}`,
    },
  };
}

export function parseDepcruiseJsonOutput(
  stdout: string,
  workspaceRootAbs: string,
  effectiveRoot: string,
): { readonly items: readonly ExternalDiagnosticItem[]; readonly limitations: readonly string[] } {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok || json.value === null || typeof json.value !== "object" || Array.isArray(json.value)) {
    return { items: [], limitations: ["depcruise returned malformed JSON output; diagnostics skipped."] };
  }
  const summaryObj = (json.value as Record<string, unknown>)["summary"] as Record<string, unknown> | undefined;
  const rawList = Array.isArray(summaryObj?.["violations"]) ? summaryObj["violations"] : [];
  return collectBoundaryNormalizedEntries({
    rawEntries: rawList,
    workspaceRootAbs,
    toolLabel: "depcruise",
    mapEntry: (raw, boundary) => parseDepcruiseEntry(raw, boundary, effectiveRoot),
  });
}

export function summarizeExternalItems(items: readonly ExternalDiagnosticItem[]) {
  return {
    total: items.length,
    errorCount: items.filter((d) => d.severity === "error").length,
    warningCount: items.filter((d) => d.severity === "warning").length,
    infoCount: items.filter((d) => d.severity === "info").length,
  };
}
