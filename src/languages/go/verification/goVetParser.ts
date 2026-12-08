import path from "node:path";
import { compareWorkspacePaths, createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ProjectUnitDescriptor,
  UnifiedDiagnostic,
  UnifiedDiagnosticsSnapshot,
} from "../../contracts/public.js";
import { GO_LANGUAGE_ID } from "../runtime/goModParser.js";

const GO_VET_LINE_WITH_COL = /^(?:\.\/)?([^:\s][^:]*\.go):(\d+):(\d+):\s*(.+)$/;
const GO_VET_LINE_NO_COL = /^(?:\.\/)?([^:\s][^:]*\.go):(\d+):\s*(.+)$/;

export interface SanitizeRootAlias {
  readonly path: string;
  readonly label: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceRootToken(text: string, root: string, label: string): string {
  if (root.length === 0) return text;
  const variants = [...new Set([root, root.replaceAll("\\", "/")])];
  let out = text;
  for (const variant of variants) {
    out =
      process.platform === "win32"
        ? out.replace(new RegExp(escapeRegex(variant), "gi"), label)
        : out.replaceAll(variant, label);
  }
  return out;
}

function toSanitizedWorkspacePath(
  rawFile: string,
  projectRootAbs: string,
  workspaceRootAbs: string,
): WorkspacePath | null {
  const absCandidate = path.isAbsolute(rawFile)
    ? path.resolve(rawFile)
    : path.resolve(projectRootAbs, rawFile);
  const rel = path.relative(workspaceRootAbs, absCandidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  const parsed = createWorkspacePath(rel.replaceAll("\\", "/"));
  return parsed.ok ? parsed.value : null;
}

function sanitizeMessageText(
  message: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
  extraRoots: readonly SanitizeRootAlias[] = [],
): string {
  const candidates = [
    { path: projectRootAbs, label: "<project>" },
    { path: workspaceRootAbs, label: "<workspace>" },
    ...extraRoots,
  ].sort((l, r) => r.path.length - l.path.length);
  let out = message;
  for (const item of candidates) {
    out = replaceRootToken(out, item.path, item.label);
  }
  return out.trim();
}

function parsePositiveInt(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? "1", 10);
  return Number.isFinite(value) ? value : 1;
}

function parseGoVetLine(
  trimmed: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
  extraRoots: readonly SanitizeRootAlias[],
): UnifiedDiagnostic | null {
  if (trimmed.length === 0 || trimmed.startsWith("# ")) return null;
  const withCol = GO_VET_LINE_WITH_COL.exec(trimmed);
  const match = withCol ?? GO_VET_LINE_NO_COL.exec(trimmed);
  if (match === null) return null;

  const fileToken = match[1] ?? "";
  const rawMsg = withCol !== null ? (withCol[4] ?? trimmed) : (match[3] ?? trimmed);
  return {
    code: "go-vet",
    category: "error",
    message: sanitizeMessageText(rawMsg, workspaceRootAbs, projectRootAbs, extraRoots),
    file: toSanitizedWorkspacePath(fileToken, projectRootAbs, workspaceRootAbs),
    position: {
      line: parsePositiveInt(match[2]),
      column: withCol !== null ? parsePositiveInt(withCol[3]) : 1,
    },
    source: "go vet",
  };
}

export function parseGoVetOutput(
  output: string,
  workspaceRootAbs: string,
  projectRootAbs: string,
  extraRoots: readonly SanitizeRootAlias[] = [],
): readonly UnifiedDiagnostic[] {
  const diagnostics: UnifiedDiagnostic[] = [];
  const seen = new Set<string>();

  for (const rawLine of output.split(/\r?\n/)) {
    const parsed = parseGoVetLine(rawLine.trim(), workspaceRootAbs, projectRootAbs, extraRoots);
    if (parsed === null) continue;
    const dedupeKey = `${parsed.file ?? ""}|${parsed.position?.line ?? 0}|${parsed.position?.column ?? 0}|${parsed.message}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      diagnostics.push(parsed);
    }
  }

  return diagnostics.sort(
    (left, right) =>
      compareWorkspacePaths(left.file ?? ("" as WorkspacePath), right.file ?? ("" as WorkspacePath)) ||
      (left.position?.line ?? 0) - (right.position?.line ?? 0) ||
      (left.position?.column ?? 0) - (right.position?.column ?? 0),
  );
}

export function buildGoVetSnapshot(params: {
  readonly projectId: ProjectUnitDescriptor["projectId"];
  readonly version: string | null;
  readonly exitCode: number | null;
  readonly combinedOutput: string;
  readonly workspaceRootAbs: string;
  readonly projectRootAbs: string;
  readonly extraRoots?: readonly SanitizeRootAlias[];
}): UnifiedDiagnosticsSnapshot {
  const extraRoots = params.extraRoots ?? [];
  const diagnostics = parseGoVetOutput(
    params.combinedOutput,
    params.workspaceRootAbs,
    params.projectRootAbs,
    extraRoots,
  );
  const finalDiagnostics: readonly UnifiedDiagnostic[] =
    diagnostics.length > 0 || params.exitCode === 0
      ? diagnostics
      : [
          {
            code: "go-vet-exit",
            category: "error",
            message: sanitizeMessageText(
              params.combinedOutput.slice(0, 400) ||
                `'go vet ./...' exited with code ${String(params.exitCode)}.`,
              params.workspaceRootAbs,
              params.projectRootAbs,
              extraRoots,
            ),
            file: null,
            position: null,
            source: "go vet",
          },
        ];

  return {
    languageId: GO_LANGUAGE_ID,
    projectId: params.projectId,
    analyzer: { name: "go vet", version: params.version ?? "unknown" },
    summary: {
      total: finalDiagnostics.length,
      errorCount: finalDiagnostics.length,
      warningCount: 0,
      suggestionCount: 0,
      messageCount: 0,
    },
    diagnostics: finalDiagnostics,
  };
}
