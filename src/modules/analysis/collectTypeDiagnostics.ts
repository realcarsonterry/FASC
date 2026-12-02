import { ts } from "ts-morph";
import type { Diagnostic } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type {
  DiagnosticCategory,
  TypeDiagnostic,
  TypeDiagnosticsReport,
} from "./domain/inspectionTypes.js";

function mapDiagnosticCategory(category: ts.DiagnosticCategory): DiagnosticCategory {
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
): TypeDiagnostic {
  const sourceFile = diagnostic.getSourceFile();
  const file = sourceFile !== undefined ? managedProject.resolveWorkspacePath(sourceFile) : null;
  const start = diagnostic.getStart();
  const position =
    sourceFile !== undefined && file !== null && start !== undefined
      ? sourceFile.getLineAndColumnAtPos(start)
      : null;
  const rawMessage = ts.flattenDiagnosticMessageText(diagnostic.compilerObject.messageText, "\n");

  return {
    code: diagnostic.getCode(),
    category: mapDiagnosticCategory(diagnostic.getCategory()),
    message: managedProject.sanitizeText(rawMessage),
    file,
    position,
  };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareDiagnostics(left: TypeDiagnostic, right: TypeDiagnostic): number {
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
  if (left.code !== right.code) {
    return left.code - right.code;
  }
  return compareStrings(left.message, right.message);
}

export function collectProjectTypeDiagnostics(
  managedProject: ManagedTsProject,
): TypeDiagnosticsReport {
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

  return {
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
