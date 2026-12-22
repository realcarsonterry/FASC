import type { SourceFile } from "ts-morph";
import {
  computeContentFingerprint,
  readFileFingerprintInsideBoundary,
} from "../../../platform/fs/atomicWrite.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import { getNodePosition } from "./runtimePurityGuards.js";
import { collectLocalTopLevelBindings } from "./localBindings.js";

const VALID_TS_TARGET_PATTERN = /\.(?:ts|tsx|mts|cts)$/i;
const DECLARATION_FILE_PATTERN = /\.d\.(?:ts|mts|cts)$/i;

export interface ValidatedTargetLocation {
  readonly targetPath: WorkspacePath;
  readonly targetSourceFile: SourceFile | null;
  readonly targetFingerprint: string | null;
}

function checkCaseConflict(
  managedProject: ManagedTsProject,
  rawTargetPath: string,
  targetPath: WorkspacePath,
  symbolId: string,
  sourcePath: WorkspacePath,
): RefactoringError | null {
  const normalizedRequested = createWorkspacePath(rawTargetPath);
  if (
    normalizedRequested.ok &&
    normalizedRequested.value !== targetPath &&
    normalizedRequested.value.toLowerCase() === targetPath.toLowerCase()
  ) {
    return {
      code: "CASE_CONFLICT_PATH",
      message: `Target path '${normalizedRequested.value}' conflicts case-insensitively with existing file '${targetPath}'.`,
      evidence: { symbolId, file: sourcePath, conflictingPath: targetPath },
    };
  }
  for (const existing of managedProject.getWorkspaceSourceFiles()) {
    if (existing.workspacePath !== targetPath && existing.workspacePath.toLowerCase() === targetPath.toLowerCase()) {
      return {
        code: "CASE_CONFLICT_PATH",
        message: `Target path '${targetPath}' conflicts case-insensitively with '${existing.workspacePath}'.`,
        evidence: { symbolId, file: targetPath, conflictingPath: existing.workspacePath },
      };
    }
  }
  return null;
}

function checkTargetImportConflict(
  targetSourceFile: SourceFile,
  targetPath: WorkspacePath,
  symbolId: string,
  symbolName: string,
): RefactoringError | null {
  for (const importDecl of targetSourceFile.getImportDeclarations()) {
    if (importDecl.getDefaultImport()?.getText() === symbolName) {
      return {
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target file '${targetPath}' already imports default binding '${symbolName}'.`,
        evidence: { symbolId, file: targetPath, position: getNodePosition(targetSourceFile, importDecl) },
      };
    }
    if (importDecl.getNamespaceImport()?.getText() === symbolName) {
      return {
        code: "TARGET_SYMBOL_CONFLICT",
        message: `Target file '${targetPath}' already imports namespace binding '${symbolName}'.`,
        evidence: { symbolId, file: targetPath, position: getNodePosition(targetSourceFile, importDecl) },
      };
    }
    for (const spec of importDecl.getNamedImports()) {
      const localName = spec.getAliasNode()?.getText() ?? spec.getName();
      if (localName === symbolName || spec.getName() === symbolName) {
        return {
          code: "TARGET_SYMBOL_CONFLICT",
          message: `Target file '${targetPath}' already imports binding '${symbolName}'.`,
          evidence: { symbolId, file: targetPath, position: getNodePosition(targetSourceFile, spec) },
        };
      }
    }
  }
  return null;
}

export function checkTargetSymbolConflict(
  targetSourceFile: SourceFile,
  targetPath: WorkspacePath,
  symbolId: string,
  symbolName: string,
): RefactoringError | null {
  const existingLocal = collectLocalTopLevelBindings(targetSourceFile).get(symbolName);
  if (existingLocal !== undefined) {
    return {
      code: "TARGET_SYMBOL_CONFLICT",
      message: `Target file '${targetPath}' already declares a top-level symbol named '${symbolName}'.`,
      evidence: { symbolId, file: targetPath, position: getNodePosition(targetSourceFile, existingLocal.statement) },
    };
  }
  return checkTargetImportConflict(targetSourceFile, targetPath, symbolId, symbolName);
}

export function validateTargetPathAndConflicts(
  managedProject: ManagedTsProject,
  sourcePath: WorkspacePath,
  symbolId: string,
  symbolName: string,
  rawTargetPath: string,
): Result<ValidatedTargetLocation, RefactoringError> {
  const resolved = managedProject.boundary.resolveInside(rawTargetPath);
  if (!resolved.ok) {
    const isEscape =
      resolved.error.code === "PATH_OUTSIDE_WORKSPACE" ||
      resolved.error.code === "SYMLINK_ESCAPE";
    return err({
      code: isEscape ? "TARGET_OUTSIDE_WORKSPACE" : "INVALID_TARGET_PATH",
      message: resolved.error.message,
      evidence: { symbolId, file: sourcePath },
    });
  }

  const targetPath = resolved.value.workspacePath;
  const caseErr = checkCaseConflict(managedProject, rawTargetPath, targetPath, symbolId, sourcePath);
  if (caseErr !== null) {
    return err(caseErr);
  }
  if (!VALID_TS_TARGET_PATTERN.test(targetPath) || DECLARATION_FILE_PATTERN.test(targetPath)) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: `Target path '${targetPath}' must be a TypeScript source file (.ts, .tsx, .mts, .cts), not a declaration or non-TS file.`,
      evidence: { symbolId, file: targetPath },
    });
  }
  if (targetPath === sourcePath) {
    return err({
      code: "SAME_SOURCE_AND_TARGET",
      message: `Target file '${targetPath}' is the same as the source file.`,
      evidence: { symbolId, file: targetPath },
    });
  }

  const targetSourceFile = managedProject.getSourceFile(targetPath);
  if (targetSourceFile !== null) {
    const conflictErr = checkTargetSymbolConflict(targetSourceFile, targetPath, symbolId, symbolName);
    if (conflictErr !== null) {
      return err(conflictErr);
    }
    return ok({
      targetPath,
      targetSourceFile,
      targetFingerprint: computeContentFingerprint(targetSourceFile.getFullText()),
    });
  }

  const diskFingerprint = readFileFingerprintInsideBoundary(managedProject.boundary, targetPath);
  if (!diskFingerprint.ok) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: diskFingerprint.error.message,
      evidence: { symbolId, file: targetPath },
    });
  }
  if (diskFingerprint.value !== null) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: `Target file '${targetPath}' already exists on disk outside the active tsconfig project.`,
      evidence: { symbolId, file: targetPath },
    });
  }

  return ok({ targetPath, targetSourceFile: null, targetFingerprint: null });
}
