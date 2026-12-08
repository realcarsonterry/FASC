import type { ProjectUnitDescriptor } from "../../languages/contracts/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";

export type ProjectUnitResolutionErrorCode =
  | "NO_SUPPORTED_PROJECT_UNIT"
  | "TSCONFIG_NOT_FOUND"
  | "PROJECT_UNIT_NOT_FOUND"
  | "AMBIGUOUS_PROJECT_UNIT";

export interface ProjectUnitCandidateSummary {
  readonly projectId: ProjectUnitDescriptor["projectId"];
  readonly language: ProjectUnitDescriptor["language"];
  readonly rootPath: ProjectUnitDescriptor["rootPath"];
  readonly configFiles: ProjectUnitDescriptor["configFiles"];
}

export interface ProjectUnitResolutionError {
  readonly code: ProjectUnitResolutionErrorCode;
  readonly message: string;
  readonly candidates?: readonly ProjectUnitCandidateSummary[];
}

export interface ProjectUnitSelector {
  readonly projectId?: string;
  readonly tsconfigPath?: string;
}

export interface ResolveProjectUnitOptions {
  readonly fallbackEmptyToTsconfigNotFound?: boolean;
}

function toCandidateSummary(unit: ProjectUnitDescriptor): ProjectUnitCandidateSummary {
  return {
    projectId: unit.projectId,
    language: unit.language,
    rootPath: unit.rootPath,
    configFiles: unit.configFiles,
  };
}

function formatCandidateList(units: readonly ProjectUnitDescriptor[]): string {
  return units.map((unit) => unit.projectId).join(", ");
}

function normalizeConfigSelector(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.\//, "");
}

function resolveByProjectId(
  projects: readonly ProjectUnitDescriptor[],
  projectId: string,
): Result<ProjectUnitDescriptor, ProjectUnitResolutionError> {
  const matched = projects.find((unit) => unit.projectId === projectId);
  if (matched !== undefined) {
    return ok(matched);
  }
  return err({
    code: "PROJECT_UNIT_NOT_FOUND",
    message: `Project unit '${projectId}' was not found. Available project units: ${formatCandidateList(projects)}.`,
    candidates: projects.map(toCandidateSummary),
  });
}

function resolveByTsconfigAlias(
  projects: readonly ProjectUnitDescriptor[],
  tsconfigPath: string,
): Result<ProjectUnitDescriptor, ProjectUnitResolutionError> {
  const normalized = normalizeConfigSelector(tsconfigPath);
  const matched = projects.filter((unit) =>
    unit.configFiles.some((cfg) => normalizeConfigSelector(cfg) === normalized),
  );
  if (matched.length === 1 && matched[0] !== undefined) {
    return ok(matched[0]);
  }
  if (matched.length > 1) {
    return err({
      code: "AMBIGUOUS_PROJECT_UNIT",
      message: `Config alias '${tsconfigPath}' matches multiple project units (${formatCandidateList(matched)}); specify an explicit projectId.`,
      candidates: matched.map(toCandidateSummary),
    });
  }
  return err({
    code: "TSCONFIG_NOT_FOUND",
    message: `No detected project unit matches config path '${tsconfigPath}'.`,
    candidates: projects.map(toCandidateSummary),
  });
}

export function resolveProjectUnit(
  projects: readonly ProjectUnitDescriptor[],
  selector: ProjectUnitSelector = {},
  options: ResolveProjectUnitOptions = {},
): Result<ProjectUnitDescriptor, ProjectUnitResolutionError> {
  if (projects.length === 0) {
    const useTsconfigCode =
      selector.tsconfigPath !== undefined || options.fallbackEmptyToTsconfigNotFound === true;
    return err({
      code: useTsconfigCode ? "TSCONFIG_NOT_FOUND" : "NO_SUPPORTED_PROJECT_UNIT",
      message: useTsconfigCode
        ? "Cannot analyze workspace without a readable tsconfig file."
        : "No supported project units were detected in workspace.",
    });
  }

  if (selector.projectId !== undefined) {
    return resolveByProjectId(projects, selector.projectId);
  }

  if (selector.tsconfigPath !== undefined) {
    return resolveByTsconfigAlias(projects, selector.tsconfigPath);
  }

  if (projects.length === 1 && projects[0] !== undefined) {
    return ok(projects[0]);
  }

  return err({
    code: "AMBIGUOUS_PROJECT_UNIT",
    message: `Workspace contains ${String(projects.length)} project units (${formatCandidateList(projects)}); specify an explicit projectId to disambiguate.`,
    candidates: projects.map(toCandidateSummary),
  });
}
