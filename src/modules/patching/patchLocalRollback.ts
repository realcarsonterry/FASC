import fs from "node:fs";
import type { WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { PatchFileDeleter, PatchFileWriter } from "./domain/patchTypes.js";
import type { ComputedPatchOperation } from "./patchComputation.js";

function extractSafeErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return "UNKNOWN_ERROR";
}

async function restoreSinglePatchOperation(
  boundary: WorkspaceBoundary,
  item: ComputedPatchOperation,
  fileWriter: PatchFileWriter,
  fileDeleter: PatchFileDeleter,
): Promise<string | null> {
  const targetPath = item.operation.path;
  if (item.action === "create") {
    const resolved = boundary.toAbsolutePath(targetPath);
    if (!resolved.ok || !fs.existsSync(resolved.value)) {
      return null;
    }
    try {
      const deleted = await fileDeleter.deleteFile(targetPath);
      if (!deleted.ok) {
        return `Local rollback failed to remove newly created '${targetPath}' [${deleted.error.code}].`;
      }
      return null;
    } catch (error: unknown) {
      return `Local rollback failed to remove newly created '${targetPath}' [${extractSafeErrorCode(error)}].`;
    }
  }

  if (item.beforeContent === null) {
    return `Local rollback missing pre-write snapshot for '${targetPath}'.`;
  }
  try {
    const restored = fileWriter.writeFile(targetPath, item.beforeContent);
    if (!restored.ok) {
      return `Local rollback failed to restore '${targetPath}' [${restored.error.code}].`;
    }
    return null;
  } catch (error: unknown) {
    return `Local rollback failed to restore '${targetPath}' [${extractSafeErrorCode(error)}].`;
  }
}

export async function rollbackAppliedPatchOperations(
  boundary: WorkspaceBoundary,
  appliedItems: readonly ComputedPatchOperation[],
  fileWriter: PatchFileWriter,
  fileDeleter: PatchFileDeleter,
): Promise<readonly string[]> {
  const warnings: string[] = [];
  for (const item of [...appliedItems].reverse()) {
    const warning = await restoreSinglePatchOperation(boundary, item, fileWriter, fileDeleter);
    if (warning !== null) {
      warnings.push(warning);
    }
  }
  return warnings;
}
