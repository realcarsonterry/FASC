import fs from "node:fs";
import path from "node:path";
import type {
  SyntaxAndPatchSupportPort,
  SyntaxCheckFileInput,
} from "../../languages/contracts/public.js";
import {
  deleteFileInBoundary,
  writeFileAtomicallyInsideBoundary,
} from "../../platform/fs/atomicWrite.js";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { validateApprovedDeleteScope } from "./domain/patchPolicy.js";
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

function countUntouchedWorkspaceFiles(
  boundary: WorkspaceBoundary,
  touchedPaths: ReadonlySet<WorkspacePath>,
  syntaxSupport: SyntaxAndPatchSupportPort,
): number {
  const ignoredDirs = new Set(syntaxSupport.getIgnoredScanDirs());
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
      const nextRel = current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!ignoredDirs.has(entry.name)) {
          stack.push({ absDir: path.join(current.absDir, entry.name), relPrefix: nextRel });
        }
        continue;
      }
      if (entry.isFile() && syntaxSupport.isManagedSourceFile(nextRel as WorkspacePath)) {
        if (!touchedPaths.has(nextRel as WorkspacePath)) {
          count += 1;
        }
      }
    }
  }
  return count;
}

async function failAndRollbackPatchWrite(
  boundary: WorkspaceBoundary,
  appliedItems: readonly ComputedPatchOperation[],
  writtenFiles: readonly WorkspacePath[],
  io: { readonly fileWriter: PatchFileWriter; readonly fileDeleter: PatchFileDeleter },
  filePath: WorkspacePath,
  message: string,
): Promise<Result<readonly WorkspacePath[], PatchingError>> {
  const rollbackWarnings = await rollbackAppliedPatchOperations(
    boundary,
    appliedItems,
    io.fileWriter,
    io.fileDeleter,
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
  io: { readonly fileWriter: PatchFileWriter; readonly fileDeleter: PatchFileDeleter },
): Promise<Result<readonly WorkspacePath[], PatchingError>> {
  const appliedItems: ComputedPatchOperation[] = [];
  const writtenFiles: WorkspacePath[] = [];

  for (const item of computed) {
    const opPath = item.operation.path;
    const isDelete = item.action === "delete";
    const verb = isDelete ? "delete" : "write";
    try {
      const outcome = isDelete
        ? await io.fileDeleter.deleteFile(opPath)
        : io.fileWriter.writeFile(opPath, item.nextContent ?? "");
      if (!outcome.ok) {
        const msg = `Failed to ${verb} '${opPath}' [${outcome.error.code}]: ${outcome.error.message}`;
        return failAndRollbackPatchWrite(boundary, appliedItems, writtenFiles, io, opPath, msg);
      }
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : `Unknown ${verb} failure.`;
      const msg = `Unexpected ${verb} failure for '${opPath}': ${detail}`;
      return failAndRollbackPatchWrite(boundary, appliedItems, writtenFiles, io, opPath, msg);
    }
    appliedItems.push(item);
    writtenFiles.push(opPath);
  }
  return ok(writtenFiles);
}

async function readBackAndVerifySyntax(
  boundary: WorkspaceBoundary,
  computed: readonly ComputedPatchOperation[],
  writtenFiles: readonly WorkspacePath[],
  syntaxSupport: SyntaxAndPatchSupportPort,
): Promise<Result<boolean, PatchingError>> {
  const filesToCheck: SyntaxCheckFileInput[] = [];

  for (const item of computed) {
    if (item.action === "delete" || !syntaxSupport.isManagedSourceFile(item.operation.path)) {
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
    try {
      filesToCheck.push({
        file: item.operation.path,
        content: fs.readFileSync(resolved.value, "utf8"),
      });
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "Unknown read-back error.";
      return err({
        code: "FS_WRITE_FAILED",
        message: `Failed to read back written file '${item.operation.path}': ${detail}`,
        file: item.operation.path,
        writtenFilesBeforeFailure: writtenFiles,
      });
    }
  }

  if (filesToCheck.length === 0) {
    return ok(true);
  }
  const verification = await syntaxSupport.verifyWrittenSyntax(filesToCheck);
  if (!verification.ok) {
    const first = verification.diagnostics[0];
    const summary =
      first !== undefined
        ? `${first.file}:${String(first.line)}:${String(first.column)} ${first.message}`
        : "Syntax error detected after writing patch.";
    return err({
      code: "POST_WRITE_PARSE_FAILED",
      message: `Post-write syntax verification failed: ${summary}`,
      ...(first !== undefined ? { file: first.file } : {}),
      writtenFilesBeforeFailure: writtenFiles,
      syntaxDiagnostics: verification.diagnostics,
    });
  }
  return ok(true);
}

function buildVerifiedPatchReceipt(
  boundary: WorkspaceBoundary,
  plan: ApplyVerifiedPatchInput["plan"],
  computed: readonly ComputedPatchOperation[],
  syntaxVerified: boolean,
  syntaxSupport: SyntaxAndPatchSupportPort,
): VerifiedPatchReceipt {
  const appliedFiles: AppliedPatchFileRecord[] = computed.map((item) => ({
    path: item.operation.path,
    action: item.action,
    changedLines: item.changedLines,
    addedLines: item.addedLines,
    removedLines: item.removedLines,
    beforeFingerprint: item.beforeFingerprint,
    afterFingerprint: item.afterFingerprint,
  }));
  return {
    schemaVersion: "1.0",
    operation: "verifiedPatch",
    mode: plan.mode,
    intent: plan.intent,
    planFingerprint: plan.planFingerprint,
    appliedFiles,
    totalChangedLines: plan.blastRadiusSummary.totalChangedLines,
    syntaxVerified,
    untouchedFilesCount: countUntouchedWorkspaceFiles(
      boundary,
      new Set<WorkspacePath>(plan.touchedFiles),
      syntaxSupport,
    ),
  };
}

export async function applyVerifiedPatch(
  input: ApplyVerifiedPatchInput,
): Promise<Result<VerifiedPatchReceipt, PatchingError>> {
  const prepared = preparePatchComputations({
    workspaceRoot: input.workspaceRoot,
    ...(input.plan.projectId !== undefined ? { projectId: input.plan.projectId } : {}),
    ...(input.plan.projectRootPath !== undefined ? { projectRootPath: input.plan.projectRootPath } : {}),
    ...(input.plan.tsconfigPath !== undefined ? { tsconfigPath: input.plan.tsconfigPath } : {}),
    mode: input.plan.mode,
    intent: input.plan.intent,
    operations: input.operations,
    policy: input.plan.effectivePolicy,
    syntaxSupport: input.syntaxSupport,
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

  const deleteScopeCheck = validateApprovedDeleteScope(
    computed.map((item) => item.operation),
    plan.expectedFileFingerprints,
    input.approvedDeleteFingerprints,
    input.requiredDeleteApprovalPaths,
  );
  if (!deleteScopeCheck.ok) {
    return deleteScopeCheck;
  }

  const io = {
    fileWriter: input.fileWriter ?? {
      writeFile: (filePath, content) =>
        writeFileAtomicallyInsideBoundary(boundary, filePath, content),
    },
    fileDeleter: input.fileDeleter ?? {
      deleteFile: (filePath) => deleteFileInBoundary(boundary, filePath),
    },
  };

  const applied = await applyComputedOperations(boundary, computed, io);
  if (!applied.ok) {
    return applied;
  }

  const syntaxResult = await readBackAndVerifySyntax(
    boundary,
    computed,
    applied.value,
    input.syntaxSupport,
  );
  if (!syntaxResult.ok) {
    const rollbackWarnings = await rollbackAppliedPatchOperations(
      boundary,
      computed,
      io.fileWriter,
      io.fileDeleter,
    );
    return err({
      ...syntaxResult.error,
      ...(rollbackWarnings.length > 0 ? { localRollbackWarnings: rollbackWarnings } : {}),
    });
  }

  return ok(buildVerifiedPatchReceipt(boundary, plan, computed, syntaxResult.value, input.syntaxSupport));
}
