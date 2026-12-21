import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  UnifiedDiagnostic,
  UnifiedDiagnosticCategory,
  UnifiedDiagnosticsSummary,
} from "../../contracts/public.js";
import { sanitizeWorkspacePathsInText } from "../runtime/pathSanitizer.js";

const FILE_DIAGNOSTIC_PATTERN =
  /^(.+?)\((\d+),(\d+)\):\s+(error|warning|message|suggestion)\s+TS(\d+):\s*(.+)$/;
const GLOBAL_DIAGNOSTIC_PATTERN =
  /^(error|warning|message|suggestion)\s+TS(\d+):\s*(.+)$/;

function parseSingleDiagnosticLine(params: {
  readonly line: string;
  readonly boundary: WorkspaceBoundary;
  readonly projectRootAbs: string;
  readonly tsconfigWorkspacePath: WorkspacePath | null;
  readonly redactRoots: readonly string[];
}): UnifiedDiagnostic | null {
  const fileMatch = FILE_DIAGNOSTIC_PATTERN.exec(params.line);
  if (fileMatch !== null) {
    const rawFile = fileMatch[1]!.trim();
    const lineNum = Number.parseInt(fileMatch[2]!, 10);
    const colNum = Number.parseInt(fileMatch[3]!, 10);
    const category = fileMatch[4]! as UnifiedDiagnosticCategory;
    const code = Number.parseInt(fileMatch[5]!, 10);
    const rawMessage = fileMatch[6]!.trim();
    const resolvedAbs = path.isAbsolute(rawFile)
      ? rawFile
      : path.resolve(params.projectRootAbs, rawFile);
    const wsRes = params.boundary.toWorkspacePath(resolvedAbs);
    const file = wsRes.ok ? wsRes.value : params.tsconfigWorkspacePath;
    return {
      code,
      category,
      message: sanitizeWorkspacePathsInText(
        rawMessage,
        params.boundary.canonicalRoot,
        params.redactRoots,
      ),
      file,
      position: wsRes.ok ? { line: lineNum, column: colNum } : null,
      source: "local_tsc",
    };
  }

  const globalMatch = GLOBAL_DIAGNOSTIC_PATTERN.exec(params.line);
  if (globalMatch !== null) {
    const category = globalMatch[1]! as UnifiedDiagnosticCategory;
    const code = Number.parseInt(globalMatch[2]!, 10);
    const rawMessage = globalMatch[3]!.trim();
    return {
      code,
      category,
      message: sanitizeWorkspacePathsInText(
        rawMessage,
        params.boundary.canonicalRoot,
        params.redactRoots,
      ),
      // Config-level error without file location explicitly points to tsconfig.json without fabricating line numbers.
      file: params.tsconfigWorkspacePath,
      position: null,
      source: "local_tsc",
    };
  }
  return null;
}

export function parseLocalTscDiagnosticsOutput(params: {
  readonly output: string;
  readonly boundary: WorkspaceBoundary;
  readonly projectRootAbs: string;
  readonly tsconfigWorkspacePath: WorkspacePath | null;
  readonly redactRoots: readonly string[];
}): readonly UnifiedDiagnostic[] {
  const diagnostics: UnifiedDiagnostic[] = [];
  for (const rawLine of params.output.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parsed = parseSingleDiagnosticLine({
      line: trimmed,
      boundary: params.boundary,
      projectRootAbs: params.projectRootAbs,
      tsconfigWorkspacePath: params.tsconfigWorkspacePath,
      redactRoots: params.redactRoots,
    });
    if (parsed !== null) {
      diagnostics.push(parsed);
    }
  }
  return diagnostics;
}

export function summarizeLocalTscDiagnostics(
  diagnostics: readonly UnifiedDiagnostic[],
): UnifiedDiagnosticsSummary {
  let errorCount = 0;
  let warningCount = 0;
  let suggestionCount = 0;
  let messageCount = 0;
  for (const item of diagnostics) {
    if (item.category === "error") errorCount += 1;
    else if (item.category === "warning") warningCount += 1;
    else if (item.category === "suggestion") suggestionCount += 1;
    else messageCount += 1;
  }
  return {
    total: diagnostics.length,
    errorCount,
    warningCount,
    suggestionCount,
    messageCount,
  };
}
