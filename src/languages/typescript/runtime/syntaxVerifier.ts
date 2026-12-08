import { Project, ts } from "ts-morph";
import type { Diagnostic, SourceFile } from "ts-morph";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

export interface SyntaxCheckFileInput {
  readonly workspacePath: WorkspacePath;
  readonly content: string;
}

export interface SyntaxVerificationDiagnostic {
  readonly file: WorkspacePath;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface SyntaxVerificationResult {
  readonly ok: boolean;
  readonly diagnostics: readonly SyntaxVerificationDiagnostic[];
}

function formatDiagnosticMessage(diagnostic: Diagnostic): string {
  const messageText = diagnostic.getMessageText();
  if (typeof messageText === "string") {
    return messageText;
  }
  return ts.flattenDiagnosticMessageText(messageText.compilerObject, "\n");
}

function collectSourceFileDiagnostics(
  workspacePath: WorkspacePath,
  sourceFile: SourceFile,
  diagnostics: readonly Diagnostic[],
  output: SyntaxVerificationDiagnostic[],
): void {
  for (const diagnostic of diagnostics) {
    const start = diagnostic.getStart() ?? 0;
    const { line, column } = sourceFile.getLineAndColumnAtPos(start);
    output.push({
      file: workspacePath,
      line,
      column,
      message: formatDiagnosticMessage(diagnostic),
    });
  }
}

export function verifyWrittenTypeScriptSyntax(
  files: readonly SyntaxCheckFileInput[],
): SyntaxVerificationResult {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipLoadingLibFiles: true,
    compilerOptions: {
      target: ts.ScriptTarget.Latest,
      jsx: ts.JsxEmit.Preserve,
      allowJs: false,
      noEmit: true,
    },
  });

  try {
    const mapped: { workspacePath: WorkspacePath; sourceFile: SourceFile }[] = [];
    for (const file of files) {
      const sourceFile = project.createSourceFile(`/${file.workspacePath}`, file.content, {
        overwrite: true,
      });
      mapped.push({ workspacePath: file.workspacePath, sourceFile });
    }

    const program = project.getProgram();
    const findings: SyntaxVerificationDiagnostic[] = [];
    for (const entry of mapped) {
      const syntactic = program.getSyntacticDiagnostics(entry.sourceFile);
      collectSourceFileDiagnostics(entry.workspacePath, entry.sourceFile, syntactic, findings);
    }

    return {
      ok: findings.length === 0,
      diagnostics: findings,
    };
  } finally {
    for (const sourceFile of project.getSourceFiles()) {
      project.removeSourceFile(sourceFile);
    }
  }
}
