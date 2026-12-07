import { err, ok } from "./result.js";
import type { Result } from "./result.js";
import { createWorkspacePath } from "./workspacePath.js";
import type { WorkspacePath, WorkspacePathError } from "./workspacePath.js";

declare const languageIdBrand: unique symbol;
declare const projectUnitIdBrand: unique symbol;

export type LanguageId = string & {
  readonly [languageIdBrand]: "LanguageId";
};

export type ProjectUnitId = string & {
  readonly [projectUnitIdBrand]: "ProjectUnitId";
};

export type ProjectRootPath = WorkspacePath | ".";

export const EXECUTION_TIERS = ["tier0_static", "tier1_exec"] as const;
export type ExecutionTier = (typeof EXECUTION_TIERS)[number];

export const GRAPH_GRANULARITIES = ["file", "package"] as const;
export type GraphGranularity = (typeof GRAPH_GRANULARITIES)[number];

export type LanguageIdErrorCode = "EMPTY_LANGUAGE_ID" | "INVALID_LANGUAGE_ID";

export interface LanguageIdError {
  readonly code: LanguageIdErrorCode;
  readonly message: string;
  readonly rawValue: string;
}

export type ProjectUnitIdErrorCode =
  | "EMPTY_PROJECT_UNIT_ID"
  | "INVALID_PROJECT_UNIT_ID_FORMAT"
  | "INVALID_PROJECT_UNIT_LANGUAGE"
  | "INVALID_PROJECT_UNIT_ROOT"
  | "INVALID_PROJECT_UNIT_VARIANT";

export interface ProjectUnitIdError {
  readonly code: ProjectUnitIdErrorCode;
  readonly message: string;
  readonly rawValue: string;
}

export interface ProjectUnitIdParts {
  readonly languageId: LanguageId;
  readonly rootPath: ProjectRootPath;
  readonly variant?: string;
}

export interface ParsedProjectUnitId {
  readonly raw: ProjectUnitId;
  readonly languageId: LanguageId;
  readonly rootPath: ProjectRootPath;
  readonly variant?: string;
}

const LANGUAGE_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const PROJECT_UNIT_VARIANT_PATTERN = /^[a-zA-Z0-9._/@-]{1,128}$/;

function langErr(code: LanguageIdErrorCode, message: string, rawValue: string) {
  return err<LanguageIdError>({ code, message, rawValue });
}

function unitErr(code: ProjectUnitIdErrorCode, message: string, rawValue: string) {
  return err<ProjectUnitIdError>({ code, message, rawValue });
}

function isValidVariant(variant: string): boolean {
  return PROJECT_UNIT_VARIANT_PATTERN.test(variant) && !variant.includes("..");
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function createLanguageId(rawValue: string): Result<LanguageId, LanguageIdError> {
  if (rawValue.length === 0) {
    return langErr("EMPTY_LANGUAGE_ID", "LanguageId must not be empty.", rawValue);
  }
  if (!LANGUAGE_ID_PATTERN.test(rawValue)) {
    return langErr(
      "INVALID_LANGUAGE_ID",
      `LanguageId '${rawValue}' must match ${LANGUAGE_ID_PATTERN.source}.`,
      rawValue,
    );
  }
  return ok(rawValue as LanguageId);
}

export function isLanguageId(value: unknown): value is LanguageId {
  return typeof value === "string" && createLanguageId(value).ok;
}

export function compareLanguageIds(left: LanguageId, right: LanguageId): number {
  return compareStrings(left, right);
}

export function createProjectRootPath(
  rawPath: string,
): Result<ProjectRootPath, WorkspacePathError> {
  return rawPath === "." ? ok(".") : createWorkspacePath(rawPath);
}

export function isProjectRootPath(value: unknown): value is ProjectRootPath {
  return typeof value === "string" && createProjectRootPath(value).ok;
}

export function formatProjectUnitId(
  parts: ProjectUnitIdParts,
): Result<ProjectUnitId, ProjectUnitIdError> {
  const languageResult = createLanguageId(parts.languageId);
  if (!languageResult.ok) {
    return unitErr("INVALID_PROJECT_UNIT_LANGUAGE", languageResult.error.message, parts.languageId);
  }

  const rootResult = createProjectRootPath(parts.rootPath);
  if (!rootResult.ok) {
    return unitErr("INVALID_PROJECT_UNIT_ROOT", rootResult.error.message, parts.rootPath);
  }

  if (parts.variant !== undefined && !isValidVariant(parts.variant)) {
    return unitErr(
      "INVALID_PROJECT_UNIT_VARIANT",
      `Invalid ProjectUnitId variant '${parts.variant}'.`,
      parts.variant,
    );
  }

  const base = `${languageResult.value}:${rootResult.value}`;
  const formatted = parts.variant !== undefined ? `${base}#${parts.variant}` : base;
  return ok(formatted as ProjectUnitId);
}

function splitUnitTarget(
  rawValue: string,
  remainder: string,
): Result<{ readonly rawRoot: string; readonly rawVariant?: string }, ProjectUnitIdError> {
  const hashIndex = remainder.indexOf("#");
  if (hashIndex === -1) {
    return ok({ rawRoot: remainder });
  }
  if (remainder.indexOf("#", hashIndex + 1) !== -1) {
    return unitErr(
      "INVALID_PROJECT_UNIT_ID_FORMAT",
      "ProjectUnitId must contain at most one '#' variant separator.",
      rawValue,
    );
  }
  return ok({ rawRoot: remainder.slice(0, hashIndex), rawVariant: remainder.slice(hashIndex + 1) });
}

export function parseProjectUnitId(
  rawValue: string,
): Result<ParsedProjectUnitId, ProjectUnitIdError> {
  if (rawValue.length === 0) {
    return unitErr("EMPTY_PROJECT_UNIT_ID", "ProjectUnitId must not be empty.", rawValue);
  }
  const colonIndex = rawValue.indexOf(":");
  if (colonIndex <= 0 || rawValue.indexOf(":", colonIndex + 1) !== -1) {
    return unitErr(
      "INVALID_PROJECT_UNIT_ID_FORMAT",
      "ProjectUnitId must follow '<languageId>:<rootPath>[#<variant>]'.",
      rawValue,
    );
  }

  const languageResult = createLanguageId(rawValue.slice(0, colonIndex));
  if (!languageResult.ok) {
    return unitErr("INVALID_PROJECT_UNIT_LANGUAGE", languageResult.error.message, rawValue);
  }

  const targetResult = splitUnitTarget(rawValue, rawValue.slice(colonIndex + 1));
  if (!targetResult.ok) {
    return targetResult;
  }

  const rootResult = createProjectRootPath(targetResult.value.rawRoot);
  if (!rootResult.ok) {
    return unitErr("INVALID_PROJECT_UNIT_ROOT", rootResult.error.message, rawValue);
  }

  const { rawVariant } = targetResult.value;
  if (rawVariant !== undefined && !isValidVariant(rawVariant)) {
    return unitErr(
      "INVALID_PROJECT_UNIT_VARIANT",
      `Invalid ProjectUnitId variant '${rawVariant}'.`,
      rawValue,
    );
  }

  const parsed: ParsedProjectUnitId = {
    raw: rawValue as ProjectUnitId,
    languageId: languageResult.value,
    rootPath: rootResult.value,
    ...(rawVariant !== undefined ? { variant: rawVariant } : {}),
  };
  return ok(parsed);
}

export function createProjectUnitId(rawValue: string): Result<ProjectUnitId, ProjectUnitIdError> {
  const parsed = parseProjectUnitId(rawValue);
  return parsed.ok ? ok(parsed.value.raw) : parsed;
}

export function isProjectUnitId(value: unknown): value is ProjectUnitId {
  return typeof value === "string" && parseProjectUnitId(value).ok;
}

export function compareProjectUnitIds(left: ProjectUnitId, right: ProjectUnitId): number {
  return compareStrings(left, right);
}

export function joinProjectRelativePath(
  projectRootPath: ProjectRootPath,
  relativePath: WorkspacePath | string,
): Result<WorkspacePath, WorkspacePathError> {
  const normalizedRelative = createWorkspacePath(relativePath);
  if (!normalizedRelative.ok) {
    return normalizedRelative;
  }
  if (projectRootPath === ".") {
    return normalizedRelative;
  }
  return createWorkspacePath(`${projectRootPath}/${normalizedRelative.value}`);
}

export function isPathInsideProjectRoot(
  filePath: WorkspacePath,
  projectRootPath: ProjectRootPath,
): boolean {
  if (projectRootPath === ".") {
    return true;
  }
  return filePath === projectRootPath || filePath.startsWith(`${projectRootPath}/`);
}
