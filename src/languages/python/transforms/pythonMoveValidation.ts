import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import type { ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  MoveSymbolPlanPayload,
  PlanMoveSymbolInput,
  PlannedFileChange,
  RefactoringError,
} from "../../contracts/public.js";
import {
  isIgnoredPythonDirName,
  isPythonSourceFilePath,
  isPythonTestFilePath,
} from "../runtime/pythonFileScanner.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import type { PythonTopLevelDecl } from "./pythonModuleIndex.js";
import type { PythonRewrittenFile } from "./pythonRenameFileIo.js";
import { isPythonDunderName, isValidPythonIdentifier } from "./pythonRenameValidation.js";

const FALLBACK_HINT = "(use verified_patch instead)";

export interface ValidatedPythonMoveTarget {
  readonly targetFile: WorkspacePath;
  readonly targetDottedModule: string;
  readonly targetExisted: boolean;
}

export function validatePythonMovableDeclaration(target: PythonTopLevelDecl): RefactoringError | null {
  if (!target.topLevel || target.kind !== "function") {
    return {
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Python native moveSymbol only supports standalone top-level functions, got '${target.kind}' (${target.qualifiedName}) ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }
  if (isPythonDunderName(target.shortName)) {
    return {
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Python dunder function '${target.shortName}' has special module semantics and cannot be moved ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }
  if (target.isDecorated) {
    return {
      code: "UNSUPPORTED_DECORATOR",
      message: `Decorated Python function '${target.shortName}' may have import-time registration or wrapper side effects; refusing native moveSymbol fail-closed ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }
  if (target.isDuplicate) {
    return {
      code: "UNSUPPORTED_DECLARATION_MERGING",
      message: `Duplicate Python function declaration '${target.shortName}' in '${target.file}' cannot be moved ${FALLBACK_HINT}.`,
      evidence: { symbolId: target.symbolId, file: target.file, position: target.position },
    };
  }
  return null;
}

export function validatePythonMoveOptions(input: PlanMoveSymbolInput): RefactoringError | null {
  if (input.closure !== undefined && input.closure.includePrivateDependencies) {
    return {
      code: "TRANSFORM_UNSUPPORTED",
      message: `Python native moveSymbol does not support closure.includePrivateDependencies ${FALLBACK_HINT}.`,
      evidence: { symbolId: input.symbolId },
    };
  }
  if (input.allowPlainClass === true) {
    return {
      code: "TRANSFORM_UNSUPPORTED",
      message: `Python native moveSymbol only supports standalone top-level functions and does not support allowPlainClass ${FALLBACK_HINT}.`,
      evidence: { symbolId: input.symbolId },
    };
  }
  return null;
}

function isInsideProjectRoot(filePath: WorkspacePath, rootPath: ProjectRootPath): boolean {
  if (rootPath === ".") return true;
  return filePath.startsWith(`${rootPath}/`);
}

function stripRootPrefix(filePath: WorkspacePath, rootPath: ProjectRootPath): string | null {
  if (rootPath === ".") return filePath;
  const prefix = `${rootPath}/`;
  return filePath.startsWith(prefix) ? filePath.slice(prefix.length) : null;
}

export function derivePythonDottedModuleForPath(
  context: PythonProjectContext,
  filePath: WorkspacePath,
): string | null {
  const roots: ProjectRootPath[] = [...context.config.sourceRoots];
  if (!roots.includes(context.projectUnit.rootPath)) {
    roots.push(context.projectUnit.rootPath);
  }
  for (const root of roots) {
    const rel = stripRootPrefix(filePath, root);
    if (rel === null || !rel.endsWith(".py")) continue;
    const parts = rel.slice(0, -3).split("/").filter((seg) => seg.length > 0);
    if (parts.length === 0) continue;
    if (parts[parts.length - 1] === "__init__") {
      parts.pop();
    }
    if (parts.length === 0) continue;
    if (parts.every((seg) => isValidPythonIdentifier(seg))) {
      return parts.join(".");
    }
  }
  return null;
}

function detectCaseConflict(
  context: PythonProjectContext,
  targetPath: WorkspacePath,
): WorkspacePath | null {
  const lowerTarget = targetPath.toLowerCase();
  for (const existing of context.files) {
    if (existing.workspacePath !== targetPath && existing.workspacePath.toLowerCase() === lowerTarget) {
      return existing.workspacePath;
    }
  }
  const dirRel = path.posix.dirname(targetPath);
  const baseName = path.posix.basename(targetPath);
  const dirAbs =
    dirRel === "." ? context.boundary.canonicalRoot : path.join(context.boundary.canonicalRoot, dirRel);
  if (!fs.existsSync(dirAbs)) return null;
  try {
    const entries = fs.readdirSync(dirAbs);
    for (const entry of entries) {
      if (entry !== baseName && entry.toLowerCase() === baseName.toLowerCase()) {
        const conflictRel = dirRel === "." ? entry : `${dirRel}/${entry}`;
        const parsed = createWorkspacePath(conflictRel);
        if (parsed.ok) return parsed.value;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function resolveRawTargetPath(
  context: PythonProjectContext,
  rawTargetPath: string,
  symbolId: string,
): Result<WorkspacePath, RefactoringError> {
  const trimmed = rawTargetPath.trim();
  if (trimmed.length === 0 || trimmed !== rawTargetPath) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: `Target Python path '${rawTargetPath}' is invalid ${FALLBACK_HINT}.`,
      evidence: { symbolId },
    });
  }
  const absCandidate = path.isAbsolute(trimmed)
    ? trimmed
    : path.resolve(context.boundary.canonicalRoot, trimmed);
  const resolved = context.boundary.resolveInside(absCandidate);
  if (!resolved.ok) {
    const code =
      resolved.error.code === "SYMLINK_ESCAPE"
        ? "SYMLINK_ESCAPE"
        : resolved.error.code === "PATH_OUTSIDE_WORKSPACE"
          ? "TARGET_OUTSIDE_WORKSPACE"
          : "INVALID_TARGET_PATH";
    return err({
      code,
      message: `${resolved.error.message} ${FALLBACK_HINT}.`,
      evidence: { symbolId },
    });
  }
  return ok(resolved.value.workspacePath);
}

export function validatePythonMoveTargetPath(params: {
  readonly context: PythonProjectContext;
  readonly sourceFile: ParsedPythonFile;
  readonly rawTargetPath: string;
  readonly symbolId: string;
}): Result<ValidatedPythonMoveTarget, RefactoringError> {
  const { context, sourceFile, rawTargetPath, symbolId } = params;
  const resolvedRes = resolveRawTargetPath(context, rawTargetPath, symbolId);
  if (!resolvedRes.ok) return resolvedRes;
  const targetFile = resolvedRes.value;

  if (!isInsideProjectRoot(targetFile, context.projectUnit.rootPath)) {
    return err({
      code: "OUTSIDE_PROJECT_BOUNDARY",
      message: `Target path '${targetFile}' is outside Python project '${context.projectUnit.projectId}' ${FALLBACK_HINT}.`,
      evidence: { symbolId, file: targetFile },
    });
  }

  const segments = targetFile.split("/");
  const baseName = segments[segments.length - 1] ?? "";
  if (
    !isPythonSourceFilePath(targetFile) ||
    baseName === "conftest.py" ||
    baseName === "__main__.py" ||
    segments.slice(0, -1).some((seg) => isIgnoredPythonDirName(seg))
  ) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: `Target path '${targetFile}' is not a valid Python module path ${FALLBACK_HINT}.`,
      evidence: { symbolId, file: targetFile },
    });
  }

  if (targetFile === sourceFile.workspacePath || targetFile.toLowerCase() === sourceFile.workspacePath.toLowerCase()) {
    return err({
      code: "SAME_SOURCE_AND_TARGET",
      message: `Source and target Python module paths resolve to the same file '${sourceFile.workspacePath}'.`,
      evidence: { symbolId, file: targetFile },
    });
  }

  const caseConflict = detectCaseConflict(context, targetFile);
  if (caseConflict !== null) {
    return err({
      code: "CASE_CONFLICT_PATH",
      message: `Target path '${targetFile}' conflicts in letter case with existing '${caseConflict}'.`,
      evidence: { symbolId, file: targetFile, conflictingPath: caseConflict },
    });
  }

  const targetIsTest = isPythonTestFilePath(targetFile, context.projectUnit.rootPath);
  if (targetIsTest !== sourceFile.isTestFile) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: `Cannot move Python function across production/test boundary ('${sourceFile.workspacePath}' -> '${targetFile}') ${FALLBACK_HINT}.`,
      evidence: { symbolId, file: targetFile },
    });
  }

  const targetDottedModule = derivePythonDottedModuleForPath(context, targetFile);
  if (targetDottedModule === null) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: `Target path '${targetFile}' does not map to a statically importable Python module ${FALLBACK_HINT}.`,
      evidence: { symbolId, file: targetFile },
    });
  }

  return ok({
    targetFile,
    targetDottedModule,
    targetExisted: context.filesByPath.has(targetFile),
  });
}

export function computePythonImportSpecifier(params: {
  readonly fromFile: WorkspacePath;
  readonly fromDottedModule: string | null;
  readonly targetDottedModule: string;
  readonly preferRelative: boolean;
}): string {
  const { fromFile, fromDottedModule, targetDottedModule, preferRelative } = params;
  if (!preferRelative || fromDottedModule === null) {
    return targetDottedModule;
  }

  const isFromInit = path.posix.basename(fromFile) === "__init__.py";
  const fromPkgParts = fromDottedModule.split(".");
  if (!isFromInit) {
    fromPkgParts.pop();
  }
  const targetParts = targetDottedModule.split(".");
  let commonLen = 0;
  while (
    commonLen < fromPkgParts.length &&
    commonLen < targetParts.length &&
    fromPkgParts[commonLen] === targetParts[commonLen]
  ) {
    commonLen += 1;
  }
  if (commonLen === 0) {
    return targetDottedModule;
  }
  const upCount = fromPkgParts.length - commonLen;
  const dots = ".".repeat(upCount + 1);
  const tail = targetParts.slice(commonLen).join(".");
  return `${dots}${tail}`;
}

function sortFingerprintEntries(
  fingerprints: Readonly<Record<string, string | null>>,
): readonly [string, string | null][] {
  return Object.entries(fingerprints).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

export function computePythonMovePlanFingerprint(payload: MoveSymbolPlanPayload): string {
  const canonical = JSON.stringify({
    schemaVersion: payload.schemaVersion,
    operation: payload.operation,
    tsconfigPath: payload.tsconfigPath,
    ...(payload.projectConfigPath !== undefined
      ? { projectConfigPath: payload.projectConfigPath }
      : {}),
    symbolId: payload.symbolId,
    symbolName: payload.symbolName,
    symbolKind: payload.symbolKind,
    isTypeOnlySymbol: payload.isTypeOnlySymbol,
    wasExported: payload.wasExported,
    preserveReExport: payload.preserveReExport,
    sourceStillReferencesSymbol: payload.sourceStillReferencesSymbol,
    sourceFile: payload.sourceFile,
    targetFile: payload.targetFile,
    targetExisted: payload.targetExisted,
    sourceFingerprint: payload.sourceFingerprint,
    expectedFileFingerprints: sortFingerprintEntries(payload.expectedFileFingerprints),
    importExtensionStyle: payload.importExtensionStyle,
    reExport: payload.reExport,
    importUpdates: payload.importUpdates,
    fileChanges: payload.fileChanges,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function buildPythonMoveFileChanges(params: {
  readonly sourceFile: WorkspacePath;
  readonly targetFile: WorkspacePath;
  readonly targetExisted: boolean;
  readonly rewrittenFiles: readonly PythonRewrittenFile[];
}): {
  readonly fileChanges: readonly PlannedFileChange[];
  readonly expectedFileFingerprints: Readonly<Record<string, string | null>>;
} {
  const { sourceFile, targetFile, targetExisted, rewrittenFiles } = params;
  const expectedFileFingerprints: Record<string, string | null> = {};
  const fileChanges: PlannedFileChange[] = [];

  for (const rewritten of rewrittenFiles) {
    const beforeFp =
      rewritten.originalContent !== null ? computeContentFingerprint(rewritten.originalContent) : null;
    expectedFileFingerprints[rewritten.workspacePath] = beforeFp;
    if (rewritten.workspacePath === sourceFile) {
      fileChanges.push({
        file: rewritten.workspacePath,
        action: "modify",
        role: "source",
        expectedBeforeFingerprint: beforeFp,
      });
    } else if (rewritten.workspacePath === targetFile) {
      fileChanges.push({
        file: rewritten.workspacePath,
        action: targetExisted ? "modify" : "create",
        role: "target",
        expectedBeforeFingerprint: beforeFp,
      });
    } else {
      fileChanges.push({
        file: rewritten.workspacePath,
        action: "modify",
        role: "consumer",
        expectedBeforeFingerprint: beforeFp,
      });
    }
  }
  return { fileChanges, expectedFileFingerprints };
}
