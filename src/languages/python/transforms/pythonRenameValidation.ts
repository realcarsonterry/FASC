import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { createProjectRootPath, formatProjectUnitId } from "../../../shared/languageId.js";
import type { ProjectRootPath, ProjectUnitId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PlanRenameSymbolInput,
  ProjectUnitDescriptor,
  RefactoringError,
  RenameSymbolPlanPayload,
} from "../../contracts/public.js";
import {
  PYTHON_CONFIG_FILENAMES,
  PYTHON_LANGUAGE_ID,
  derivePythonRootPathFromConfig,
  inspectPythonProjectConfig,
} from "../runtime/pythonConfigParser.js";

const VALID_PYTHON_IDENTIFIER_PATTERN = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;
const PYTHON_DUNDER_PATTERN = /^__.*__$/;
const PYTHON_CONFIG_NAME_SET: ReadonlySet<string> = new Set(PYTHON_CONFIG_FILENAMES);

const PYTHON_KEYWORDS: ReadonlySet<string> = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
]);

export function isPythonDunderName(name: string): boolean {
  return PYTHON_DUNDER_PATTERN.test(name);
}

export function isValidPythonIdentifier(name: string): boolean {
  return (
    name.length > 0 &&
    name.trim() === name &&
    VALID_PYTHON_IDENTIFIER_PATTERN.test(name) &&
    !PYTHON_KEYWORDS.has(name)
  );
}

export function validatePythonNewIdentifierName(
  newName: string,
  symbolId: string,
): RefactoringError | null {
  if (
    newName.length === 0 ||
    newName.trim() !== newName ||
    newName === "_" ||
    isPythonDunderName(newName) ||
    !VALID_PYTHON_IDENTIFIER_PATTERN.test(newName) ||
    PYTHON_KEYWORDS.has(newName)
  ) {
    return {
      code: "INVALID_NEW_NAME",
      message: `New Python symbol name '${newName}' is not a valid non-reserved Python identifier.`,
      evidence: { symbolId },
    };
  }
  return null;
}

function findNearestPythonProjectRoot(
  boundary: WorkspaceBoundary,
  filePath: WorkspacePath,
): ProjectRootPath | null {
  let dir = path.posix.dirname(filePath);
  for (;;) {
    for (const fileName of PYTHON_CONFIG_FILENAMES) {
      const candidateRel = dir === "." ? fileName : `${dir}/${fileName}`;
      const resolved = boundary.resolveInside(path.join(boundary.canonicalRoot, candidateRel));
      if (resolved.ok && fs.existsSync(resolved.value.absolutePath)) {
        const parsedRoot = dir === "." ? ok("." as ProjectRootPath) : createProjectRootPath(dir);
        if (parsedRoot.ok) return parsedRoot.value;
      }
    }
    if (dir === "." || dir.length === 0) return null;
    const parent = path.posix.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function resolvePythonProjectUnit(
  boundary: WorkspaceBoundary,
  input: Pick<PlanRenameSymbolInput, "projectConfigPath" | "tsconfigPath" | "symbolId">,
  sourceFilePath: WorkspacePath,
): Result<ProjectUnitDescriptor, RefactoringError> {
  const explicitConfig = input.projectConfigPath ?? input.tsconfigPath;
  let rootPath: ProjectRootPath | null;

  if (explicitConfig !== undefined) {
    const baseName = path.posix.basename(explicitConfig);
    if (!PYTHON_CONFIG_NAME_SET.has(baseName)) {
      return err({
        code: "WORKSPACE_INVALID",
        message: `Expected Python project config path (${PYTHON_CONFIG_FILENAMES.join("/")}), got '${explicitConfig}'.`,
        evidence: { symbolId: input.symbolId, file: sourceFilePath },
      });
    }
    rootPath = derivePythonRootPathFromConfig(explicitConfig);
  } else {
    rootPath = findNearestPythonProjectRoot(boundary, sourceFilePath);
    if (rootPath === null) {
      return err({
        code: "WORKSPACE_INVALID",
        message: `Could not locate Python project config (${PYTHON_CONFIG_FILENAMES.join("/")}) for '${sourceFilePath}'.`,
        evidence: { symbolId: input.symbolId, file: sourceFilePath },
      });
    }
  }

  const configRes = inspectPythonProjectConfig(boundary, rootPath);
  if (!configRes.ok) {
    return err({
      code: configRes.error.code === "SYMLINK_ESCAPE" ? "SYMLINK_ESCAPE" : "WORKSPACE_INVALID",
      message: configRes.error.message,
      evidence: { symbolId: input.symbolId, file: sourceFilePath },
    });
  }
  if (configRes.value.manifestPath === null) {
    return err({
      code: "WORKSPACE_INVALID",
      message: `No Python project manifest found under '${rootPath}'.`,
      evidence: { symbolId: input.symbolId, file: sourceFilePath },
    });
  }

  const formattedId = formatProjectUnitId({ languageId: PYTHON_LANGUAGE_ID, rootPath });
  const projectId = (
    formattedId.ok ? formattedId.value : `${PYTHON_LANGUAGE_ID}:${rootPath}`
  ) as ProjectUnitId;
  const projectName = configRes.value.pyproject?.projectName ?? null;
  const location = rootPath === "." ? "root" : rootPath;

  return ok({
    projectId,
    language: PYTHON_LANGUAGE_ID,
    ecosystem: "python",
    displayName:
      projectName !== null ? `Python (${projectName} @ ${location})` : `Python (${location})`,
    rootPath,
    configFiles: configRes.value.configFiles,
    sourceRoots: configRes.value.sourceRoots,
    manifestPath: configRes.value.manifestPath,
    graphGranularity: "file",
  });
}

function sortFingerprintEntries(
  fingerprints: Readonly<Record<string, string | null>>,
): readonly [string, string | null][] {
  return Object.entries(fingerprints).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

export function computePythonRenamePlanFingerprint(payload: RenameSymbolPlanPayload): string {
  const canonical = JSON.stringify({
    schemaVersion: payload.schemaVersion,
    operation: payload.operation,
    tsconfigPath: payload.tsconfigPath,
    ...(payload.projectConfigPath !== undefined
      ? { projectConfigPath: payload.projectConfigPath }
      : {}),
    symbolId: payload.symbolId,
    newSymbolId: payload.newSymbolId,
    symbolName: payload.symbolName,
    newName: payload.newName,
    symbolKind: payload.symbolKind,
    wasExported: payload.wasExported,
    affectsPublicApi: payload.affectsPublicApi,
    publicApiEntryFilesAffected: payload.publicApiEntryFilesAffected,
    sourceFile: payload.sourceFile,
    sourceFingerprint: payload.sourceFingerprint,
    expectedFileFingerprints: sortFingerprintEntries(payload.expectedFileFingerprints),
    edits: payload.edits,
    fileChanges: payload.fileChanges,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}
