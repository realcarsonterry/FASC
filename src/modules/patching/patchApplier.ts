import fs from "node:fs";
import path from "node:path";
import {
  deleteFileInBoundary,
  writeFileAtomicallyInsideBoundary,
} from "../../platform/fs/atomicWrite.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { verifyWrittenTypeScriptSyntax } from "../../platform/ts-project/syntaxVerifier.js";
import type { SyntaxCheckFileInput } from "../../platform/ts-project/syntaxVerifier.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  AppliedPatchFileRecord,
  ApplyVerifiedPatchInput,
  PatchFileDeleter,
  PatchFileWriter,
  PatchingError,
  VerifiedPatchReceipt,
} from "./domain/patchTypes.js";
import { rollbackAppliedPatchOperations } from "./patchLocalRollback.js";
import { preparePatchComputations } from "./patchPlanner.js";
import type { ComputedPatchOperation } from "./patchPlanner.js";

const TS_SOURCE_EXTENSION_PATTERN = /\.(?:ts|tsx|mts|cts)$/i;
const IGNORED_SCAN_DIRS = new Set([".git", "node_modules"]);

function countUntouchedWorkspaceFiles(
  boundary: WorkspaceBoundary,
  touchedPaths: ReadonlySet<WorkspacePath>,
): number {
  let count = 0;
  const stack: { readonly absDir: string; readonly relPrefix: string }[] = [
    { absDir: boundary.canonicalRoot, relPrefix: "" },
  ];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (!IGNORED_SCAN_DIRS.has(entry.name)) {
          const nextPrefix = current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name;
          stack.push({ absDir: path.join(current.absDir, entry.name), relPrefix: nextPrefix });
        }
        continue;
      }
      if (!entry.isFile() || !TS_SOURCE_EXTENSION_PATTERN.test(entry.name)) {
        continue;
      }
      const relPath = (
        current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name
      ) as WorkspacePath;
      if (!touchedPaths.has(relPath)) {
        count += 1;
      }
    }
  }

  return count;
}

async function failAndRollbackPatchWrite(
  boundary: WorkspaceBoundary,
  appliedItems: readonly ComputedPatchOperation[],
  writtenFiles: readonly WorkspacePath[],
  fileWriter: PatchFileWriter,
  fileDeleter: PatchFileDeleter,
  filePath: WorkspacePath,
  message: string,
): Promise<Result<readonly WorkspacePath[], PatchingError>> {
  const rollbackWarnings = await rollbackAppliedPatchOperations(
    boundary,
    appliedItems,
    fileWriter,
    fileDeleter,
  );
  return err({
    code: "FS_WRITE_FAILED",
    message,
    file: filePath,
    writtenFilesBeforeFailure: writtenFiles,
    ...(rollbackWarnings.length > 0 ? { localRollbackWarnings: rollbackWarnings } : {}),
  });
}

async function applyComputedOperations(
  boundary: WorkspaceBoundary,
  computed: readonly ComputedPatchOperation[],
  fileWriter: PatchFileWriter,
  fileDeleter: PatchFileDeleter,
): Promise<Result<readonly WorkspacePath[], PatchingError>> {
  const appliedItems: ComputedPatchOperation[] = [];
  const writtenFiles: WorkspacePath[] = [];

  for (const item of computed) {
    if (item.action === "delete") {
      try {
        const deleted = await fileDeleter.deleteFile(item.operation.path);
        if (!deleted.ok) {
          return failAndRollbackPatchWrite(
            boundary,
            appliedItems,
            writtenFiles,
            fileWriter,
            fileDeleter,
            item.operation.path,
            `Failed to delete '${item.operation.path}' [${deleted.error.code}]: ${deleted.error.message}`,
          );
        }
      } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : "Unknown delete failure.";
        return failAndRollbackPatchWrite(
          boundary,
          appliedItems,
          writtenFiles,
          fileWriter,
          fileDeleter,
          item.operation.path,
          `Unexpected delete failure for '${item.operation.path}': ${detail}`,
        );
      }
      appliedItems.push(item);
      writtenFiles.push(item.operation.path);
      continue;
    }

    try {
      const written = fileWriter.writeFile(item.operation.path, item.nextContent ?? "");
      if (!written.ok) {
        return failAndRollbackPatchWrite(
          boundary,
          appliedItems,
          writtenFiles,
          fileWriter,
          fileDeleter,
          item.operation.path,
          `Failed to write '${item.operation.path}' [${written.error.code}]: ${written.error.message}`,
        );
      }
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "Unknown write failure.";
      return failAndRollbackPatchWrite(
        boundary,
        appliedItems,
        writtenFiles,
        fileWriter,
        fileDeleter,
        item.operation.path,
        `Unexpected write failure for '${item.operation.path}': ${detail}`,
      );
    }
    appliedItems.push(item);
    writtenFiles.push(item.operation.path);
  }

  return ok(writtenFiles);
}

function readBackAndVerifySyntax(
  boundary: WorkspaceBoundary,
  computed: readonly ComputedPatchOperation[],
  writtenFiles: readonly WorkspacePath[],
): Result<boolean, PatchingError> {
  const filesToCheck: SyntaxCheckFileInput[] = [];

  for (const item of computed) {
    if (item.action === "delete" || !TS_SOURCE_EXTENSION_PATTERN.test(item.operation.path)) {
      continue;
    }
    const resolved = boundary.toAbsolutePath(item.operation.path);
    if (!resolved.ok) {
      return err({
        code: "FS_WRITE_FAILED",
        message: `Failed to resolve written file '${item.operation.path}' for syntax check: ${resolved.error.message}`,
        file: item.operation.path,
        writtenFilesBeforeFailure: writtenFiles,
      });
    }
    let diskContent: string;
    try {
      diskContent = fs.readFileSync(resolved.value, "utf8");
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "Unknown read-back error.";
      return err({
        code: "FS_WRITE_FAILED",
        message: `Failed to read back written file '${item.operation.path}': ${detail}`,
        file: item.operation.path,
        writtenFilesBeforeFailure: writtenFiles,
      });
    }
    filesToCheck.push({ workspacePath: item.operation.path, content: diskContent });
  }

  if (filesToCheck.length === 0) {
    return ok(true);
  }

  const verification = verifyWrittenTypeScriptSyntax(filesToCheck);
  if (!verification.ok) {
    const first = verification.diagnostics[0];
    const summary =
      first !== undefined
        ? `${first.file}:${String(first.line)}:${String(first.column)} ${first.message}`
        : "TypeScript syntax error detected after writing patch.";
    return err({
      code: "POST_WRITE_PARSE_FAILED",
      message: `Post-write TypeScript syntax verification failed: ${summary}`,
      ...(first !== undefined ? { file: first.file } : {}),
      writtenFilesBeforeFailure: writtenFiles,
      syntaxDiagnostics: verification.diagnostics,
    });
  }

  return ok(true);
}

export async function applyVerifiedPatch(
  input: ApplyVerifiedPatchInput,
): Promise<Result<VerifiedPatchReceipt, PatchingError>> {
  const prepared = preparePatchComputations({
    workspaceRoot: input.workspaceRoot,
    tsconfigPath: input.plan.tsconfigPath,
    mode: input.plan.mode,
    intent: input.plan.intent,
    operations: input.operations,
    policy: input.plan.effectivePolicy,
  });
  if (!prepared.ok) {
    return prepared;
  }

  const { boundary, plan, computed } = prepared.value;
  if (plan.planFingerprint !== input.plan.planFingerprint) {
    return err({
      code: "STALE_PLAN_FINGERPRINT",
      message:
        "Patch planFingerprint does not match the normalized patch payload; re-plan before applying.",
    });
  }

  const fileWriter: PatchFileWriter = input.fileWriter ?? {
    writeFile: (filePath, content) =>
      writeFileAtomicallyInsideBoundary(boundary, filePath, content),
  };
  const fileDeleter: PatchFileDeleter = input.fileDeleter ?? {
    deleteFile: (filePath) => deleteFileInBoundary(boundary, filePath),
  };

  const applied = await applyComputedOperations(boundary, computed, fileWriter, fileDeleter);
  if (!applied.ok) {
    return applied;
  }

  const syntaxResult = readBackAndVerifySyntax(boundary, computed, applied.value);
  if (!syntaxResult.ok) {
    const rollbackWarnings = await rollbackAppliedPatchOperations(
      boundary,
      computed,
      fileWriter,
      fileDeleter,
    );
    return err({
      ...syntaxResult.error,
      ...(rollbackWarnings.length > 0 ? { localRollbackWarnings: rollbackWarnings } : {}),
    });
  }

  const appliedFiles: AppliedPatchFileRecord[] = computed.map((item) => ({
    path: item.operation.path,
    action: item.action,
    changedLines: item.changedLines,
    beforeFingerprint: item.beforeFingerprint,
    afterFingerprint: item.afterFingerprint,
  }));

  const touchedSet = new Set<WorkspacePath>(plan.touchedFiles);
  return ok({
    schemaVersion: "1.0",
    operation: "verifiedPatch",
    mode: plan.mode,
    intent: plan.intent,
    planFingerprint: plan.planFingerprint,
    appliedFiles,
    totalChangedLines: plan.blastRadiusSummary.totalChangedLines,
    syntaxVerified: syntaxResult.value,
    untouchedFilesCount: countUntouchedWorkspaceFiles(boundary, touchedSet),
  });
}
