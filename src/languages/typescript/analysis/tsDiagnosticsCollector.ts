import { ts } from "ts-morph";
import type { Diagnostic } from "ts-morph";
import type {
  UnifiedDiagnostic,
  UnifiedDiagnosticCategory,
  UnifiedDiagnosticsSnapshot,
} from "../../contracts/public.js";
import type { LanguageId, ProjectUnitId } from "../../../shared/languageId.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";

function mapDiagnosticCategory(category: ts.DiagnosticCategory): UnifiedDiagnosticCategory {
  switch (category) {
    case ts.DiagnosticCategory.Error:
      return "error";
    case ts.DiagnosticCategory.Warning:
      return "warning";
    case ts.DiagnosticCategory.Suggestion:
      return "suggestion";
    case ts.DiagnosticCategory.Message:
      return "message";
  }
}

function mapDiagnostic(
  managedProject: ManagedTsProject,
  diagnostic: Diagnostic,
): UnifiedDiagnostic {
  const sourceFile = diagnostic.getSourceFile();
  const resolvedFile =
    sourceFile !== undefined ? managedProject.resolveWorkspacePath(sourceFile) : null;
  const start = diagnostic.getStart();
  const position =
    sourceFile !== undefined && resolvedFile !== null && start !== undefined
      ? sourceFile.getLineAndColumnAtPos(start)
      : null;
  // Config-level diagnostics (e.g. TS5107) have no source file position; point explicitly
  // to the project's tsconfig path without fabricating a line/column number.
  const file = resolvedFile ?? (sourceFile === undefined ? managedProject.tsconfigPath : null);
  const rawMessage = ts.flattenDiagnosticMessageText(diagnostic.compilerObject.messageText, "\n");

  return {
    code: diagnostic.getCode(),
    category: mapDiagnosticCategory(diagnostic.getCategory()),
    message: managedProject.sanitizeText(rawMessage),
    file,
    position,
    source: "typescript",
  };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareDiagnostics(left: UnifiedDiagnostic, right: UnifiedDiagnostic): number {
  const fileCmp = compareStrings(left.file ?? "", right.file ?? "");
  if (fileCmp !== 0) {
    return fileCmp;
  }
  const lineDiff = (left.position?.line ?? 0) - (right.position?.line ?? 0);
  if (lineDiff !== 0) {
    return lineDiff;
  }
  const colDiff = (left.position?.column ?? 0) - (right.position?.column ?? 0);
  if (colDiff !== 0) {
    return colDiff;
  }
  const codeCmp = compareStrings(String(left.code), String(right.code));
  if (codeCmp !== 0) {
    return codeCmp;
  }
  return compareStrings(left.message, right.message);
}

export function collectTsTypeDiagnostics(
  managedProject: ManagedTsProject,
  languageId: LanguageId,
  projectId: ProjectUnitId,
): UnifiedDiagnosticsSnapshot {
  const diagnostics = managedProject
    .getPreEmitDiagnostics()
    .map((diagnostic) => mapDiagnostic(managedProject, diagnostic))
    .sort(compareDiagnostics);

  let errorCount = 0;
  let warningCount = 0;
  let suggestionCount = 0;
  let messageCount = 0;

  for (const item of diagnostics) {
    switch (item.category) {
      case "error":
        errorCount += 1;
        break;
      case "warning":
        warningCount += 1;
        break;
      case "suggestion":
        suggestionCount += 1;
        break;
      case "message":
        messageCount += 1;
        break;
    }
  }

  const version = managedProject.getTypeScriptVersion();
  const configHash = managedProject.getCompilerOptionsFingerprint().hash;
  const depHash = managedProject.getDependencyContextHash();

  return {
    languageId,
    projectId,
    analyzer: {
      name: "typescript",
      version,
    },
    comparability: {
      toolchainSource: "builtin",
      analyzerName: "typescript",
      analyzerVersion: version,
      configFingerprintHash: configHash,
      dependencyContextHash: depHash,
    },
    summary: {
      total: diagnostics.length,
      errorCount,
      warningCount,
      suggestionCount,
      messageCount,
    },
    diagnostics,
  };
}
