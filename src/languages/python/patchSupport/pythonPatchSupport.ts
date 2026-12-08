import { collectSyntaxErrors, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type {
  SyntaxErrorNodeInfo,
  SyntaxNode,
  TreeSitterRuntime,
} from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  SyntaxAndPatchSupportPort,
  SyntaxCheckDiagnostic,
  SyntaxCheckFileInput,
  SyntaxCheckResult,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import {
  PYTHON_IGNORED_DIRS,
  isPythonSourceFilePath,
  isPythonTestFilePath,
} from "../runtime/pythonFileScanner.js";

const MAX_SYNTAX_ERRORS_PER_FILE = 25;

function formatSyntaxErrorMessage(error: SyntaxErrorNodeInfo): string {
  if (error.kind === "missing") {
    return `Missing expected Python syntax token '${error.nodeType}'.`;
  }
  return error.snippet.length > 0
    ? `Python syntax error near '${error.snippet}'.`
    : "Python syntax error detected in AST.";
}

function verifyPythonBlockIndentation(
  file: WorkspacePath,
  root: SyntaxNode,
  lines: readonly string[],
  diagnostics: SyntaxCheckDiagnostic[],
): void {
  walkSyntaxTree(root, (node) => {
    if (node.type !== "module" && node.type !== "block") {
      return true;
    }
    let expectedColumn: number | null = node.type === "module" ? 0 : null;
    let lastRow = -1;
    for (const child of node.namedChildren) {
      if (child === null || child.type === "comment") continue;
      const { row, column } = child.startPosition;
      if (row === lastRow) continue;
      lastRow = row;
      const leading = (lines[row] ?? "").slice(0, column);
      if (leading.includes("\t") && leading.includes(" ")) {
        diagnostics.push({
          file,
          line: row + 1,
          column: column + 1,
          message: "Inconsistent use of tabs and spaces in Python indentation.",
        });
        return false;
      }
      if (expectedColumn === null) {
        expectedColumn = column;
      } else if (column !== expectedColumn) {
        diagnostics.push({
          file,
          line: row + 1,
          column: column + 1,
          message: `Python indentation mismatch: expected column ${String(expectedColumn + 1)}, found ${String(column + 1)}.`,
        });
        return false;
      }
    }
    return true;
  });
}

async function verifySinglePythonFile(
  runtime: TreeSitterRuntime,
  entry: SyntaxCheckFileInput,
  diagnostics: SyntaxCheckDiagnostic[],
): Promise<void> {
  if (!isPythonSourceFilePath(entry.file)) {
    return;
  }

  const parsed = await runtime.parseSource("python", entry.content);
  if (!parsed.ok) {
    diagnostics.push({
      file: entry.file,
      line: 1,
      column: 1,
      message: `Failed to parse Python source '${entry.file}': ${parsed.error.message}`,
    });
    return;
  }

  const tree = parsed.value;
  try {
    const errors = collectSyntaxErrors(tree.rootNode, MAX_SYNTAX_ERRORS_PER_FILE);
    for (const error of errors) {
      diagnostics.push({
        file: entry.file,
        line: error.position.line,
        column: error.position.column,
        message: formatSyntaxErrorMessage(error),
      });
    }
    if (errors.length === 0) {
      verifyPythonBlockIndentation(
        entry.file,
        tree.rootNode,
        entry.content.split(/\r?\n/),
        diagnostics,
      );
    }
  } finally {
    tree.dispose();
  }
}

export function createPythonPatchSupport(runtime: TreeSitterRuntime): SyntaxAndPatchSupportPort {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    executionTier: "tier0_static",
    async verifyWrittenSyntax(files: readonly SyntaxCheckFileInput[]): Promise<SyntaxCheckResult> {
      const diagnostics: SyntaxCheckDiagnostic[] = [];
      for (const entry of files) {
        await verifySinglePythonFile(runtime, entry, diagnostics);
      }
      return diagnostics.length === 0 ? { ok: true } : { ok: false, diagnostics };
    },
    isTestFilePath: (filePath, projectRoot) => isPythonTestFilePath(filePath, projectRoot),
    isManagedSourceFile: (filePath) => isPythonSourceFilePath(filePath),
    getIgnoredScanDirs: () => PYTHON_IGNORED_DIRS,
  };
}
