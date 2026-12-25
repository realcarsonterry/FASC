import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { formatProjectUnitId } from "../../../shared/languageId.js";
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
import { GO_LANGUAGE_ID, inspectGoProjectConfig } from "../runtime/goModParser.js";

const VALID_GO_IDENTIFIER_PATTERN = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;

const GO_KEYWORDS = new Set<string>([
  "break",
  "case",
  "chan",
  "const",
  "continue",
  "default",
  "defer",
  "else",
  "fallthrough",
  "for",
  "func",
  "go",
  "goto",
  "if",
  "import",
  "interface",
  "map",
  "package",
  "range",
  "return",
  "select",
  "struct",
  "switch",
  "type",
  "var",
]);

const GO_PREDECLARED_IDENTIFIERS = new Set<string>([
  "any",
  "append",
  "bool",
  "byte",
  "cap",
  "clear",
  "close",
  "comparable",
  "complex",
  "complex64",
  "complex128",
  "copy",
  "delete",
  "error",
  "false",
  "float32",
  "float64",
  "imag",
  "int",
  "int8",
  "int16",
  "int32",
  "int64",
  "iota",
  "len",
  "make",
  "max",
  "min",
  "new",
  "nil",
  "panic",
  "print",
  "println",
  "real",
  "recover",
  "rune",
  "string",
  "true",
  "uint",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "uintptr",
]);

export function isGoExportedIdentifier(name: string): boolean {
  const first = name[0];
  return first !== undefined && first >= "A" && first <= "Z";
}

export function isGoPredeclaredIdentifier(name: string): boolean {
  return GO_PREDECLARED_IDENTIFIERS.has(name);
}

export function validateGoNewIdentifierName(
  newName: string,
  symbolId: string,
): RefactoringError | null {
  if (
    newName.length === 0 ||
    newName.trim() !== newName ||
    newName === "_" ||
    !VALID_GO_IDENTIFIER_PATTERN.test(newName) ||
    GO_KEYWORDS.has(newName) ||
    GO_PREDECLARED_IDENTIFIERS.has(newName)
  ) {
    return {
      code: "INVALID_NEW_NAME",
      message: `New Go symbol name '${newName}' is not a valid non-reserved Go identifier.`,
      evidence: { symbolId },
    };
  }
  return null;
}

function extractRootFromGoModPath(configPath: WorkspacePath): ProjectRootPath | null {
  if (configPath === "go.mod") {
    return "." as ProjectRootPath;
  }
  if (!configPath.endsWith("/go.mod")) {
    return null;
  }
  const root = configPath.slice(0, -"/go.mod".length);
  return root.length > 0 ? (root as ProjectRootPath) : null;
}

function findNearestGoModRoot(
  boundary: WorkspaceBoundary,
  filePath: WorkspacePath,
): ProjectRootPath | null {
  let dir = path.posix.dirname(filePath);
  for (;;) {
    const candidateRel = dir === "." ? "go.mod" : `${dir}/go.mod`;
    const resolved = boundary.resolveInside(path.join(boundary.canonicalRoot, candidateRel));
    if (resolved.ok && fs.existsSync(resolved.value.absolutePath)) {
      return dir as ProjectRootPath;
    }
    if (dir === "." || dir.length === 0) {
      return null;
    }
    const parent = path.posix.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

export function resolveGoProjectUnit(
  boundary: WorkspaceBoundary,
  input: Pick<PlanRenameSymbolInput, "projectConfigPath" | "tsconfigPath" | "symbolId">,
  sourceFilePath: WorkspacePath,
): Result<ProjectUnitDescriptor, RefactoringError> {
  const explicitConfig = input.projectConfigPath ?? input.tsconfigPath;
  let rootPath: ProjectRootPath | null;
  if (explicitConfig !== undefined) {
    rootPath = extractRootFromGoModPath(explicitConfig);
    if (rootPath === null) {
      return err({
        code: "WORKSPACE_INVALID",
        message: `Expected Go module config path ending with 'go.mod', got '${explicitConfig}'.`,
        evidence: { symbolId: input.symbolId, file: sourceFilePath },
      });
    }
  } else {
    rootPath = findNearestGoModRoot(boundary, sourceFilePath);
    if (rootPath === null) {
      return err({
        code: "WORKSPACE_INVALID",
        message: `Could not locate 'go.mod' for Go source file '${sourceFilePath}'.`,
        evidence: { symbolId: input.symbolId, file: sourceFilePath },
      });
    }
  }

  const configRes = inspectGoProjectConfig(boundary, rootPath);
  if (!configRes.ok) {
    return err({
      code: "WORKSPACE_INVALID",
      message: configRes.error.message,
      evidence: { symbolId: input.symbolId, file: sourceFilePath },
    });
  }

  const formattedId = formatProjectUnitId({ languageId: GO_LANGUAGE_ID, rootPath });
  const projectId = (formattedId.ok ? formattedId.value : `${GO_LANGUAGE_ID}:${rootPath}`) as ProjectUnitId;
  return ok({
    projectId,
    language: GO_LANGUAGE_ID,
    ecosystem: "go",
    displayName: configRes.value.displayName,
    rootPath,
    configFiles: [configRes.value.manifestPath],
    sourceRoots: [rootPath],
    manifestPath: configRes.value.manifestPath,
    graphGranularity: "package",
  });
}

function sortFingerprintEntries(
  fingerprints: Readonly<Record<string, string | null>>,
): readonly [string, string | null][] {
  return Object.entries(fingerprints).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

export function computeGoRenamePlanFingerprint(payload: RenameSymbolPlanPayload): string {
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
