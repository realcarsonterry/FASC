import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { normalizeCliPathToWorkspace } from "../../../platform/process/cliProbePrimitives.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ExternalDiagnosticItem,
  ExternalDiagnosticSeverity,
} from "../../contracts/public.js";

export interface ParsedEslintOutput {
  readonly items: readonly ExternalDiagnosticItem[];
  readonly limitations: readonly string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactHostRoots(text: string, roots: readonly string[]): string {
  let result = text;
  for (const root of roots) {
    if (root.length === 0) continue;
    const posix = root.split(path.sep).join("/");
    result = result.split(root).join("<workspace>");
    if (posix !== root) {
      result = result.split(posix).join("<workspace>");
    }
  }
  return result;
}

function mapEslintSeverity(rawSeverity: unknown, fatal: boolean): Result<ExternalDiagnosticSeverity, string> {
  if (fatal) return ok("error");
  if (rawSeverity === 2) return ok("error");
  if (rawSeverity === 1) return ok("warning");
  if (rawSeverity === 0) return ok("info");
  return err(`Unexpected ESLint message severity '${String(rawSeverity)}'.`);
}

function parsePositiveInt(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 ? raw : undefined;
}

function parseEslintMessage(
  rawMsg: unknown,
  wsFile: WorkspacePath,
  rootsToRedact: readonly string[],
): Result<ExternalDiagnosticItem, string> {
  if (!isPlainRecord(rawMsg)) {
    return err("ESLint JSON output contains a non-object diagnostic message entry.");
  }
  if (typeof rawMsg["message"] !== "string") {
    return err("ESLint JSON output contains a diagnostic message without a string 'message' field.");
  }
  const fatal = rawMsg["fatal"] === true;
  const severityRes = mapEslintSeverity(rawMsg["severity"], fatal);
  if (!severityRes.ok) return severityRes;

  const rawRuleId = rawMsg["ruleId"];
  const ruleId =
    typeof rawRuleId === "string" && rawRuleId.trim().length > 0
      ? rawRuleId.trim()
      : fatal
        ? "eslint/fatal-parse-error"
        : "eslint/unknown-rule";
  const line = parsePositiveInt(rawMsg["line"]) ?? 1;
  const column = parsePositiveInt(rawMsg["column"]);
  const message = redactHostRoots(rawMsg["message"], rootsToRedact);

  return ok({
    tool: "eslint",
    category: "lint",
    ruleId,
    severity: severityRes.value,
    file: wsFile,
    line,
    ...(column !== undefined ? { column } : {}),
    message,
  });
}

function parseEslintFileEntry(
  rawEntry: unknown,
  boundary: WorkspaceBoundary,
  projectRootAbs: string,
  rootsToRedact: readonly string[],
): Result<{ readonly items: readonly ExternalDiagnosticItem[]; readonly droppedOutside: boolean }, string> {
  if (!isPlainRecord(rawEntry)) {
    return err("ESLint JSON output contains a non-object file result entry.");
  }
  const filePath = rawEntry["filePath"];
  const messages = rawEntry["messages"];
  if (typeof filePath !== "string" || filePath.trim().length === 0 || !Array.isArray(messages)) {
    return err("ESLint JSON output contains a file result missing 'filePath' or 'messages' array.");
  }
  const wsFile = normalizeCliPathToWorkspace(boundary, projectRootAbs, filePath);
  if (wsFile === null) {
    return ok({ items: [], droppedOutside: messages.length > 0 });
  }
  const items: ExternalDiagnosticItem[] = [];
  for (const rawMsg of messages) {
    const parsedMsg = parseEslintMessage(rawMsg, wsFile, rootsToRedact);
    if (!parsedMsg.ok) return parsedMsg;
    items.push(parsedMsg.value);
  }
  return ok({ items, droppedOutside: false });
}

export function parseEslintJsonOutput(
  stdout: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
): Result<ParsedEslintOutput, string> {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return err("ESLint returned empty stdout instead of a JSON report array.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return err("ESLint returned malformed or truncated JSON output.");
  }
  if (!Array.isArray(parsed)) {
    return err("ESLint JSON output root must be an array of file result objects.");
  }
  const boundaryRes = createWorkspaceBoundary(workspaceRootAbs);
  if (!boundaryRes.ok) {
    return err(`Workspace boundary check failed while parsing ESLint output: ${boundaryRes.error.message}`);
  }
  const rootsToRedact = [workspaceRootAbs, projectRootAbs, boundaryRes.value.canonicalRoot];
  const items: ExternalDiagnosticItem[] = [];
  let droppedOutside = 0;

  for (const rawEntry of parsed) {
    const entryRes = parseEslintFileEntry(rawEntry, boundaryRes.value, projectRootAbs, rootsToRedact);
    if (!entryRes.ok) return entryRes;
    if (entryRes.value.droppedOutside) droppedOutside += 1;
    items.push(...entryRes.value.items);
  }
  const limitations =
    droppedOutside > 0
      ? [`eslint reported ${String(droppedOutside)} file(s) outside workspace boundary (dropped).`]
      : [];
  return ok({ items, limitations });
}
