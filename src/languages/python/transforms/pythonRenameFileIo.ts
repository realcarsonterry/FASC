import fs from "node:fs";
import { deleteFileInBoundarySync } from "../../../platform/fs/atomicWrite.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { collectSyntaxErrors, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode, TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  RefactoringError,
  RefactoringFileWriter,
  RefactoringSyntaxErrorDetail,
  TransformPlan,
} from "../../contracts/public.js";
import { isPythonSourceFilePath } from "../runtime/pythonFileScanner.js";

export interface PythonRewrittenFile {
  readonly workspacePath: WorkspacePath;
  readonly originalContent: string | null;
  readonly updatedContent: string;
}

export function rollbackPythonWrittenFiles(
  boundary: WorkspaceBoundary,
  writtenPaths: readonly WorkspacePath[],
  originals: ReadonlyMap<WorkspacePath, string | null>,
  writer: RefactoringFileWriter,
): readonly string[] {
  const warnings: string[] = [];
  for (const filePath of [...writtenPaths].reverse()) {
    const original = originals.get(filePath);
    if (original === undefined) continue;
    if (original === null) {
      const removed = deleteFileInBoundarySync(boundary, filePath);
      if (!removed.ok) {
        warnings.push(`Local rollback failed to delete created '${filePath}' [${removed.error.code}].`);
      }
      continue;
    }
    try {
      const restored = writer.writeFile(filePath, original);
      if (!restored.ok) {
        warnings.push(`Local rollback failed to restore '${filePath}' [${restored.error.code}].`);
      }
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      warnings.push(`Local rollback failed to restore '${filePath}': ${detail}`);
    }
  }
  return warnings;
}

export function writePythonFilesSafely(
  boundary: WorkspaceBoundary,
  plan: Pick<TransformPlan, "symbolId">,
  rewritten: readonly PythonRewrittenFile[],
  originals: ReadonlyMap<WorkspacePath, string | null>,
  writer: RefactoringFileWriter,
): Result<void, RefactoringError> {
  const writtenBeforeFailure: WorkspacePath[] = [];
  for (const file of rewritten) {
    try {
      const writeRes = writer.writeFile(file.workspacePath, file.updatedContent);
      if (!writeRes.ok) {
        const warnings = rollbackPythonWrittenFiles(boundary, writtenBeforeFailure, originals, writer);
        return err({
          code: "FS_WRITE_FAILED",
          message: `Failed to write '${file.workspacePath}': ${writeRes.error.message}`,
          evidence: {
            symbolId: plan.symbolId,
            file: file.workspacePath,
            writtenFilesBeforeFailure: writtenBeforeFailure,
            ...(warnings.length > 0 ? { localRollbackWarnings: warnings } : {}),
          },
        });
      }
      writtenBeforeFailure.push(file.workspacePath);
    } catch (error: unknown) {
      const warnings = rollbackPythonWrittenFiles(boundary, writtenBeforeFailure, originals, writer);
      const detail = error instanceof Error ? error.message : "Unknown write error.";
      return err({
        code: "FS_WRITE_FAILED",
        message: `Unexpected write failure for '${file.workspacePath}': ${detail}`,
        evidence: {
          symbolId: plan.symbolId,
          file: file.workspacePath,
          writtenFilesBeforeFailure: writtenBeforeFailure,
          ...(warnings.length > 0 ? { localRollbackWarnings: warnings } : {}),
        },
      });
    }
  }
  return ok(undefined);
}

function verifyPythonIndentation(
  filePath: WorkspacePath,
  root: SyntaxNode,
  lines: readonly string[],
  diagnostics: RefactoringSyntaxErrorDetail[],
): void {
  walkSyntaxTree(root, (node) => {
    if (node.type !== "module" && node.type !== "block") return true;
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
          file: filePath,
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
          file: filePath,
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

async function checkSingleWrittenPythonFile(
  runtime: TreeSitterRuntime,
  filePath: WorkspacePath,
  content: string,
  diagnostics: RefactoringSyntaxErrorDetail[],
): Promise<void> {
  if (!isPythonSourceFilePath(filePath)) return;
  const cleanContent = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const parsed = await runtime.parseSource("python", cleanContent);
  if (!parsed.ok) {
    diagnostics.push({
      file: filePath,
      line: 1,
      column: 1,
      message: `Tree-sitter Python parser failed [${parsed.error.code}]: ${parsed.error.message}`,
    });
    return;
  }
  const tree = parsed.value;
  try {
    const syntaxErrs = collectSyntaxErrors(tree.rootNode, 20);
    for (const item of syntaxErrs) {
      diagnostics.push({
        file: filePath,
        line: item.position.line,
        column: item.position.column,
        message: `Python syntax ${item.kind} (${item.nodeType}): ${item.snippet}`,
      });
    }
    if (syntaxErrs.length === 0) {
      verifyPythonIndentation(filePath, tree.rootNode, cleanContent.split(/\r?\n/), diagnostics);
    }
  } finally {
    tree.dispose();
  }
}

export async function verifyWrittenPythonSyntax(
  runtime: TreeSitterRuntime,
  boundary: WorkspaceBoundary,
  rewritten: readonly PythonRewrittenFile[],
  usedCustomWriter: boolean,
): Promise<Result<ReadonlyMap<WorkspacePath, string>, readonly RefactoringSyntaxErrorDetail[]>> {
  const readBack = new Map<WorkspacePath, string>();
  const diagnostics: RefactoringSyntaxErrorDetail[] = [];

  for (const file of rewritten) {
    const absRes = boundary.toAbsolutePath(file.workspacePath);
    const content =
      absRes.ok && fs.existsSync(absRes.value)
        ? fs.readFileSync(absRes.value, "utf8")
        : usedCustomWriter
          ? file.updatedContent
          : null;
    if (content === null) {
      diagnostics.push({
        file: file.workspacePath,
        line: 1,
        column: 1,
        message: `Written Python file '${file.workspacePath}' was not found on disk during post-write verification.`,
      });
      continue;
    }
    readBack.set(file.workspacePath, content);
    await checkSingleWrittenPythonFile(runtime, file.workspacePath, content, diagnostics);
  }

  return diagnostics.length === 0 ? ok(readBack) : err(diagnostics);
}
