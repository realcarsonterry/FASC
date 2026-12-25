import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { isPathInsideProjectRoot } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { createWorkspacePath } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { MoveSymbolPlanPayload, RefactoringError } from "../../contracts/public.js";
import {
  createGoBuildTagResolver,
  describeGoFileNameBuildConstraint,
  evaluateGoFileNameConstraint,
  parseGoBuildHeader,
  parseGoVersionMinor,
} from "../runtime/buildConstraints.js";
import type { GoFileNameBuildConstraint } from "../runtime/buildConstraints.js";
import {
  parseGoBuildTagExpression,
  parseGoLegacyBuildLines,
} from "../runtime/buildTagExpression.js";
import type { GoBuildTagExpr } from "../runtime/buildTagExpression.js";
import {
  getGoPackageDir,
  isGoSourceFilePath,
  isGoTestFilePath,
} from "../runtime/goFileScanner.js";
import type { GoProjectContext, ParsedGoFile } from "../runtime/goProjectContext.js";

function mapTargetBoundaryError(
  code: string,
  message: string,
  symbolId: string,
): RefactoringError {
  if (code === "SYMLINK_ESCAPE") {
    return { code: "SYMLINK_ESCAPE", message, evidence: { symbolId } };
  }
  if (code === "PATH_OUTSIDE_WORKSPACE") {
    return { code: "TARGET_OUTSIDE_WORKSPACE", message, evidence: { symbolId } };
  }
  return { code: "INVALID_TARGET_PATH", message, evidence: { symbolId } };
}

function findCaseConflictInDirectory(
  boundary: WorkspaceBoundary,
  context: GoProjectContext,
  targetPath: WorkspacePath,
): WorkspacePath | null {
  const targetLower = targetPath.toLowerCase();
  for (const decision of context.buildSelection.decisions) {
    if (decision.workspacePath !== targetPath && decision.workspacePath.toLowerCase() === targetLower) {
      return decision.workspacePath;
    }
  }
  const absRes = boundary.toAbsolutePath(targetPath);
  if (!absRes.ok) return null;
  const parentAbs = path.dirname(absRes.value);
  const targetBase = path.basename(absRes.value);
  const targetBaseLower = targetBase.toLowerCase();
  let entries: string[];
  try {
    entries = fs.readdirSync(parentAbs);
  } catch {
    return null;
  }
  const conflictName = entries.find(
    (entry) => entry !== targetBase && entry.toLowerCase() === targetBaseLower,
  );
  if (conflictName === undefined) return null;
  const dirRel = path.posix.dirname(targetPath);
  const conflictRel = dirRel === "." ? conflictName : `${dirRel}/${conflictName}`;
  const parsed = createWorkspacePath(conflictRel);
  return parsed.ok ? parsed.value : null;
}

function validateTargetSamePackageAndRole(
  boundary: WorkspaceBoundary,
  context: GoProjectContext,
  sourceFile: ParsedGoFile,
  targetPath: WorkspacePath,
  symbolId: string,
): RefactoringError | null {
  if (targetPath === sourceFile.workspacePath) {
    return {
      code: "SAME_SOURCE_AND_TARGET",
      message: `Target path '${targetPath}' is identical to source file '${sourceFile.workspacePath}'.`,
      evidence: { symbolId, file: targetPath },
    };
  }
  const caseConflict = findCaseConflictInDirectory(boundary, context, targetPath);
  if (caseConflict !== null) {
    return {
      code: "CASE_CONFLICT_PATH",
      message: `Target Go file '${targetPath}' conflicts in case with existing file '${caseConflict}'.`,
      evidence: { symbolId, file: targetPath, conflictingPath: caseConflict },
    };
  }
  const targetDir = getGoPackageDir(targetPath);
  if (targetDir !== sourceFile.packageDir) {
    return {
      code: "INVALID_TARGET_PATH",
      message: `Cross-package Go moveSymbol is not supported: source '${sourceFile.workspacePath}' is in package directory '${sourceFile.packageDir}', while target '${targetPath}' is in '${targetDir}'.`,
      evidence: { symbolId, file: targetPath },
    };
  }
  if (isGoTestFilePath(targetPath) !== sourceFile.isTestFile) {
    return {
      code: "INVALID_TARGET_PATH",
      message: `Cannot move Go function between test file and non-test file ('${sourceFile.workspacePath}' -> '${targetPath}').`,
      evidence: { symbolId, file: targetPath },
    };
  }
  return null;
}

export function validateGoMoveTargetPath(
  boundary: WorkspaceBoundary,
  context: GoProjectContext,
  sourceFile: ParsedGoFile,
  rawTargetPath: string,
  symbolId: string,
): Result<WorkspacePath, RefactoringError> {
  const trimmed = rawTargetPath.trim();
  if (trimmed.length === 0) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: "Target Go file path must not be empty.",
      evidence: { symbolId, file: sourceFile.workspacePath },
    });
  }

  const resolved = boundary.resolveInside(trimmed);
  if (!resolved.ok) {
    return err(mapTargetBoundaryError(resolved.error.code, resolved.error.message, symbolId));
  }
  const targetPath = resolved.value.workspacePath;

  if (!isPathInsideProjectRoot(targetPath, context.projectUnit.rootPath)) {
    return err({
      code: "OUTSIDE_PROJECT_BOUNDARY",
      message: `Target Go file '${targetPath}' is outside Go project root '${context.projectUnit.rootPath}'.`,
      evidence: { symbolId, file: targetPath },
    });
  }

  const baseName = path.posix.basename(targetPath);
  if (!isGoSourceFilePath(targetPath) || baseName === ".go" || baseName.startsWith(".") || baseName.startsWith("_")) {
    return err({
      code: "INVALID_TARGET_PATH",
      message: `Target path '${targetPath}' is not a valid Go source file path.`,
      evidence: { symbolId, file: targetPath },
    });
  }

  const roleErr = validateTargetSamePackageAndRole(boundary, context, sourceFile, targetPath, symbolId);
  return roleErr !== null ? err(roleErr) : ok(targetPath);
}

function serializeBuildTagExpr(expr: GoBuildTagExpr | null): string {
  if (expr === null) return "";
  switch (expr.kind) {
    case "constant":
      return expr.value ? "const(true)" : "const(false)";
    case "tag":
      return `tag(${expr.name})`;
    case "not":
      return `not(${serializeBuildTagExpr(expr.operand)})`;
    case "and":
      return `and(${serializeBuildTagExpr(expr.left)},${serializeBuildTagExpr(expr.right)})`;
    case "or":
      return `or(${serializeBuildTagExpr(expr.left)},${serializeBuildTagExpr(expr.right)})`;
  }
}

interface CanonicalGoBuildConstraint {
  readonly fileNameConstraint: GoFileNameBuildConstraint;
  readonly modernCanonical: string;
  readonly legacyCanonical: string;
}

function extractCanonicalConstraint(
  filePath: WorkspacePath,
  content: string | null,
  symbolId: string,
): Result<CanonicalGoBuildConstraint, RefactoringError> {
  const fileNameConstraint = describeGoFileNameBuildConstraint(path.posix.basename(filePath));
  if (content === null) {
    return ok({ fileNameConstraint, modernCanonical: "", legacyCanonical: "" });
  }
  const header = parseGoBuildHeader(content);
  if (header.malformed.length > 0) {
    return err({
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `BUILD_CONTEXT_UNRESOLVED: Malformed Go build header in '${filePath}': ${header.malformed.join("; ")}.`,
      evidence: { symbolId, file: filePath },
    });
  }
  let modernExpr: GoBuildTagExpr | null = null;
  if (header.modernExpression !== null) {
    modernExpr = parseGoBuildTagExpression(header.modernExpression);
    if (modernExpr === null) {
      return err({
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `BUILD_CONTEXT_UNRESOLVED: Unparseable //go:build expression in '${filePath}'.`,
        evidence: { symbolId, file: filePath },
      });
    }
  }
  let legacyExpr: GoBuildTagExpr | null = null;
  if (header.legacyExpressions.length > 0) {
    legacyExpr = parseGoLegacyBuildLines(header.legacyExpressions);
    if (legacyExpr === null) {
      return err({
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `BUILD_CONTEXT_UNRESOLVED: Unparseable // +build constraint in '${filePath}'.`,
        evidence: { symbolId, file: filePath },
      });
    }
  }
  return ok({
    fileNameConstraint,
    modernCanonical: serializeBuildTagExpr(modernExpr),
    legacyCanonical: serializeBuildTagExpr(legacyExpr),
  });
}

function areCanonicalConstraintsEqual(
  left: CanonicalGoBuildConstraint,
  right: CanonicalGoBuildConstraint,
): boolean {
  return (
    left.fileNameConstraint.os === right.fileNameConstraint.os &&
    left.fileNameConstraint.arch === right.fileNameConstraint.arch &&
    left.modernCanonical === right.modernCanonical &&
    left.legacyCanonical === right.legacyCanonical
  );
}

export function checkGoMoveBuildConstraintsCompatibility(
  context: GoProjectContext,
  sourceFile: ParsedGoFile,
  targetPath: WorkspacePath,
  targetFile: ParsedGoFile | undefined,
  symbolId: string,
): RefactoringError | null {
  if (context.buildSelection.unresolvedConditions.length > 0) {
    return {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `BUILD_CONTEXT_UNRESOLVED: Go build participation cannot be statically confirmed for ${String(context.buildSelection.unresolvedPaths.length)} file(s); refusing native moveSymbol fail-closed (${context.buildSelection.unresolvedConditions.join("; ")}).`,
      evidence: { symbolId, file: sourceFile.workspacePath },
    };
  }

  const decisionByPath = new Map(
    context.buildSelection.decisions.map((decision) => [decision.workspacePath, decision]),
  );
  const sourceDecision = decisionByPath.get(sourceFile.workspacePath);
  if (sourceDecision === undefined || !sourceDecision.included || sourceDecision.reason === "unresolved") {
    return {
      code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      message: `Source Go file '${sourceFile.workspacePath}' is not actively included under current Go build constraints.`,
      evidence: { symbolId, file: sourceFile.workspacePath },
    };
  }

  const targetDecision = decisionByPath.get(targetPath);
  if (targetDecision !== undefined && (!targetDecision.included || targetDecision.reason === "unresolved")) {
    return {
      code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      message: `Target Go file '${targetPath}' is excluded or unresolved under current Go build constraints (${targetDecision.reason}).`,
      evidence: { symbolId, file: targetPath },
    };
  }

  if (targetFile === undefined) {
    const resolver = createGoBuildTagResolver(
      context.buildSelection.conditions,
      parseGoVersionMinor(context.config.goVersion),
    );
    const nameMatch = evaluateGoFileNameConstraint(path.posix.basename(targetPath), resolver);
    if (nameMatch !== "true") {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: `New target Go file '${targetPath}' has platform filename constraint that is not active under current Go build conditions.`,
        evidence: { symbolId, file: targetPath },
      };
    }
  }

  const sourceConstraint = extractCanonicalConstraint(sourceFile.workspacePath, sourceFile.content, symbolId);
  if (!sourceConstraint.ok) return sourceConstraint.error;
  const targetConstraint = extractCanonicalConstraint(
    targetPath,
    targetFile !== undefined ? targetFile.content : null,
    symbolId,
  );
  if (!targetConstraint.ok) return targetConstraint.error;

  if (!areCanonicalConstraintsEqual(sourceConstraint.value, targetConstraint.value)) {
    return {
      code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
      message: `Go build constraints differ between source '${sourceFile.workspacePath}' and target '${targetPath}'; refusing moveSymbol fail-closed to prevent breaking other build targets.`,
      evidence: { symbolId, file: targetPath },
    };
  }

  return null;
}

function sortFingerprintEntries(
  fingerprints: Readonly<Record<string, string | null>>,
): readonly [string, string | null][] {
  return Object.entries(fingerprints).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

export function computeGoMovePlanFingerprint(payload: MoveSymbolPlanPayload): string {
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
