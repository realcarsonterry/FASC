import fs from "node:fs";
import { deleteFileInBoundarySync } from "../../../platform/fs/atomicWrite.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { collectSyntaxErrors } from "../../../platform/treesitter/index.js";
import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  RefactoringError,
  RefactoringFileWriter,
  RefactoringSyntaxErrorDetail,
  TransformPlan,
} from "../../contracts/public.js";
import { isGoSourceFilePath } from "../runtime/goFileScanner.js";

export interface GoRewrittenFile {
  readonly workspacePath: WorkspacePath;
  readonly originalContent: string | null;
  readonly updatedContent: string;
}

export function rollbackGoWrittenFiles(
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

export function writeGoFilesSafely(
  boundary: WorkspaceBoundary,
  plan: Pick<TransformPlan, "symbolId">,
  rewritten: readonly GoRewrittenFile[],
  originals: ReadonlyMap<WorkspacePath, string | null>,
  writer: RefactoringFileWriter,
): Result<void, RefactoringError> {
  const writtenBeforeFailure: WorkspacePath[] = [];
  for (const file of rewritten) {
    try {
      const writeRes = writer.writeFile(file.workspacePath, file.updatedContent);
      if (!writeRes.ok) {
        const warnings = rollbackGoWrittenFiles(boundary, writtenBeforeFailure, originals, writer);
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
      const warnings = rollbackGoWrittenFiles(boundary, writtenBeforeFailure, originals, writer);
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

async function checkSingleWrittenGoFile(
  runtime: TreeSitterRuntime,
  filePath: WorkspacePath,
  content: string,
  diagnostics: RefactoringSyntaxErrorDetail[],
): Promise<void> {
  if (!isGoSourceFilePath(filePath)) return;
  const parsed = await runtime.parseSource("go", content);
  if (!parsed.ok) {
    diagnostics.push({
      file: filePath,
      line: 1,
      column: 1,
      message: `Tree-sitter Go parser failed [${parsed.error.code}]: ${parsed.error.message}`,
    });
    return;
  }
  const tree = parsed.value;
  try {
    for (const item of collectSyntaxErrors(tree.rootNode, 20)) {
      diagnostics.push({
        file: filePath,
        line: item.position.line,
        column: item.position.column,
        message: `Go syntax ${item.kind} (${item.nodeType}): ${item.snippet}`,
      });
    }
  } finally {
    tree.dispose();
  }
}

export async function verifyWrittenGoSyntax(
  runtime: TreeSitterRuntime,
  boundary: WorkspaceBoundary,
  rewritten: readonly GoRewrittenFile[],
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
        message: `Written Go file '${file.workspacePath}' was not found on disk during post-write verification.`,
      });
      continue;
    }
    readBack.set(file.workspacePath, content);
    await checkSingleWrittenGoFile(runtime, file.workspacePath, content, diagnostics);
  }

  return diagnostics.length === 0 ? ok(readBack) : err(diagnostics);
}
