import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  normalizeCliPathToWorkspace,
  parseJsonDocumentSafely,
} from "../../../platform/process/cliProbePrimitives.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { DeadCodeFinding, DeadCodeFindingKind } from "../../contracts/public.js";

function parseNamedEntry(
  entry: unknown,
  labelPrefix?: string,
): { readonly fullName: string; readonly line: number | undefined } | null {
  if (typeof entry === "string") {
    if (entry.length === 0) return null;
    const fullName = labelPrefix !== undefined ? `${labelPrefix}.${entry}` : entry;
    return { fullName, line: undefined };
  }
  if (typeof entry !== "object" || entry === null) return null;
  const obj = entry as Record<string, unknown>;
  const rawName = typeof obj["name"] === "string" ? obj["name"] : "";
  if (rawName.length === 0) return null;
  const rawLine = obj["line"];
  const line = typeof rawLine === "number" && rawLine >= 1 ? rawLine : undefined;
  const fullName = labelPrefix !== undefined ? `${labelPrefix}.${rawName}` : rawName;
  return { fullName, line };
}

function appendNamedItems(
  target: DeadCodeFinding[],
  rawItems: unknown,
  file: WorkspacePath,
  kind: DeadCodeFindingKind,
  labelPrefix?: string,
): void {
  if (!Array.isArray(rawItems)) return;
  for (const entry of rawItems) {
    const parsed = parseNamedEntry(entry, labelPrefix);
    if (parsed === null) continue;
    target.push({
      tool: "knip",
      kind,
      file,
      ...(parsed.line !== undefined ? { line: parsed.line } : {}),
      ...(kind === "unused_dependency"
        ? { dependencyName: parsed.fullName }
        : { symbolName: parsed.fullName }),
      confidence: kind === "unused_symbol" ? "medium" : "high",
      message: `knip reported ${kind.replace("_", " ")} '${parsed.fullName}'.`,
    });
  }
}

function appendMemberMap(target: DeadCodeFinding[], raw: unknown, file: WorkspacePath): void {
  if (Array.isArray(raw)) {
    appendNamedItems(target, raw, file, "unused_symbol");
    return;
  }
  if (typeof raw !== "object" || raw === null) return;
  for (const [owner, entries] of Object.entries(raw as Record<string, unknown>)) {
    appendNamedItems(target, entries, file, "unused_symbol", owner);
  }
}

function parseIssueRecord(
  raw: unknown,
  boundary: WorkspaceBoundary,
  effectiveRoot: string,
  findings: DeadCodeFinding[],
): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const issue = raw as Record<string, unknown>;
  const rawFile = typeof issue["file"] === "string" ? issue["file"] : "";
  if (rawFile.length === 0) return false;
  const wsFile = normalizeCliPathToWorkspace(boundary, effectiveRoot, rawFile);
  if (wsFile === null) return true;
  appendNamedItems(findings, issue["exports"], wsFile, "unused_export");
  appendNamedItems(findings, issue["types"], wsFile, "unused_export");
  appendMemberMap(findings, issue["enumMembers"], wsFile);
  appendMemberMap(findings, issue["classMembers"], wsFile);
  appendNamedItems(findings, issue["dependencies"], wsFile, "unused_dependency");
  appendNamedItems(findings, issue["devDependencies"], wsFile, "unused_dependency");
  appendNamedItems(findings, issue["optionalPeerDependencies"], wsFile, "unused_dependency");
  return false;
}

export function parseKnipJsonOutput(
  stdout: string,
  workspaceRootAbs: string,
  effectiveRoot: string,
): { readonly findings: readonly DeadCodeFinding[]; readonly limitations: readonly string[] } {
  const json = parseJsonDocumentSafely(stdout);
  if (!json.ok) {
    return {
      findings: [],
      limitations: ["knip returned malformed JSON output; dead-code findings skipped."],
    };
  }
  if (json.value === null) return { findings: [], limitations: [] };
  if (typeof json.value !== "object" || Array.isArray(json.value)) {
    return { findings: [], limitations: ["knip JSON output root was not an object."] };
  }
  const boundaryRes = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundaryRes.ok) return { findings: [], limitations: [boundaryRes.error.message] };

  const root = json.value as Record<string, unknown>;
  const findings: DeadCodeFinding[] = [];
  let dropped = 0;
  if (Array.isArray(root["files"])) {
    for (const rawFile of root["files"]) {
      if (typeof rawFile !== "string" || rawFile.trim().length === 0) continue;
      const wsFile = normalizeCliPathToWorkspace(boundaryRes.value, effectiveRoot, rawFile);
      if (wsFile === null) {
        dropped += 1;
        continue;
      }
      findings.push({
        tool: "knip",
        kind: "unused_file",
        file: wsFile,
        confidence: "high",
        message: "Unused file reported by knip.",
      });
    }
  }
  if (Array.isArray(root["issues"])) {
    for (const rawIssue of root["issues"]) {
      if (parseIssueRecord(rawIssue, boundaryRes.value, effectiveRoot, findings)) dropped += 1;
    }
  }
  const limitations =
    dropped > 0
      ? [`knip reported ${String(dropped)} entry/entries outside workspace boundary (dropped).`]
      : [];
  return { findings, limitations };
}
