import crypto from "node:crypto";
import path from "node:path";
import type {
  LanguagePortError,
  ProjectDetectionHints,
  ProjectDetectorPort,
  ProjectUnitDescriptor,
} from "../../languages/contracts/public.js";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { FsBoundaryError, WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { createGitClient } from "../../platform/git-cli/gitClient.js";
import { compareLanguageIds, compareProjectUnitIds } from "../../shared/languageId.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { computeWorkspaceRevision } from "./revision.js";
import { scanWorkspaceStackInventory } from "./stackInventory.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
  WorkspaceRevision,
  WorkspaceStackInventory,
} from "./types.js";

function mapBoundaryError(error: FsBoundaryError): WorkspaceError {
  switch (error.code) {
    case "WORKSPACE_ROOT_NOT_FOUND":
      return { code: "WORKSPACE_ROOT_NOT_FOUND", message: error.message };
    case "WORKSPACE_ROOT_NOT_DIRECTORY":
      return { code: "WORKSPACE_ROOT_NOT_DIRECTORY", message: error.message };
    case "SYMLINK_ESCAPE":
      return { code: "SYMLINK_ESCAPE", message: error.message };
    case "PATH_OUTSIDE_WORKSPACE":
    case "INVALID_WORKSPACE_PATH":
      return { code: "INVALID_TSCONFIG_PATH", message: error.message };
    case "FS_IO_ERROR":
      return { code: "WORKSPACE_IO_ERROR", message: error.message };
  }
}

function mapDetectorError(error: LanguagePortError): WorkspaceError {
  switch (error.causeCode) {
    case "SYMLINK_ESCAPE":
      return { code: "SYMLINK_ESCAPE", message: error.message };
    case "PATH_OUTSIDE_WORKSPACE":
    case "INVALID_WORKSPACE_PATH":
      return { code: "INVALID_TSCONFIG_PATH", message: error.message };
    case "WORKSPACE_ROOT_NOT_FOUND":
      return { code: "WORKSPACE_ROOT_NOT_FOUND", message: error.message };
    case "WORKSPACE_ROOT_NOT_DIRECTORY":
      return { code: "WORKSPACE_ROOT_NOT_DIRECTORY", message: error.message };
    default:
      return {
        code: error.code === "INVALID_INPUT" ? "INVALID_TSCONFIG_PATH" : "WORKSPACE_IO_ERROR",
        message: error.message,
      };
  }
}

function deriveWorkspaceId(canonicalRoot: string): string {
  const normalizedKey =
    process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
  const digest = crypto.createHash("sha256").update(normalizedKey).digest("hex");
  return `ws_${digest.slice(0, 16)}`;
}

async function detectWorkspaceProjects(
  boundary: WorkspaceBoundary,
  detectors: readonly ProjectDetectorPort[],
  explicitConfigPath: WorkspacePath | undefined,
): Promise<Result<readonly ProjectUnitDescriptor[], WorkspaceError>> {
  if (detectors.length === 0) {
    return ok([]);
  }

  const orderedDetectors = [...detectors].sort((left, right) =>
    compareLanguageIds(left.languageId, right.languageId),
  );
  const hints: ProjectDetectionHints | undefined =
    explicitConfigPath !== undefined ? { explicitConfigPath } : undefined;
  const byId = new Map<string, ProjectUnitDescriptor>();

  for (const detector of orderedDetectors) {
    const detected = await detector.detectProjects({
      workspaceRootAbs: boundary.canonicalRoot,
      ...(hints !== undefined ? { hints } : {}),
    });
    if (!detected.ok) {
      return err(mapDetectorError(detected.error));
    }
    for (const project of detected.value) {
      byId.set(project.projectId, project);
    }
  }

  const projects = [...byId.values()].sort((left, right) =>
    compareProjectUnitIds(left.projectId, right.projectId),
  );
  return ok(projects);
}

function projectTransitionalTsconfigPath(
  projects: readonly ProjectUnitDescriptor[],
): WorkspacePath | null {
  const tsProject = projects.find((project) => project.language === "typescript");
  return tsProject?.configFiles[0] ?? null;
}

function buildProjectsHealthCheck(
  projects: readonly ProjectUnitDescriptor[],
): WorkspaceHealthCheck {
  if (projects.length === 0) {
    return {
      id: "projects",
      status: "fail",
      message: "No supported project units were detected in workspace.",
    };
  }
  const summary = projects.map((project) => project.projectId).join(", ");
  return {
    id: "projects",
    status: "pass",
    message: `Detected ${String(projects.length)} supported project unit(s): ${summary}.`,
  };
}

function buildGitHealthCheck(revision: WorkspaceRevision): WorkspaceHealthCheck {
  if (revision.kind === "git") {
    const dirtyNote = revision.dirty ? "working tree has uncommitted changes" : "working tree clean";
    return {
      id: "git_repository",
      status: "pass",
      message: `Git revision detected (${revision.gitScope}, ${dirtyNote}).`,
    };
  }
  return {
    id: "git_repository",
    status: "warn",
    message: `Git revision unavailable (${revision.degradedReason}); fell back to content-hash fingerprint.`,
  };
}

function deriveOverallStatus(checks: readonly WorkspaceHealthCheck[]): WorkspaceHealthStatus {
  if (checks.some((check) => check.status === "fail")) {
    return "unhealthy";
  }
  if (checks.some((check) => check.status === "warn")) {
    return "degraded";
  }
  return "healthy";
}

async function discoverSubmodulePaths(
  boundary: WorkspaceBoundary,
  revision: WorkspaceRevision,
): Promise<readonly WorkspacePath[]> {
  if (revision.kind !== "git") {
    return [];
  }
  const gitClient = createGitClient();
  const listed = await gitClient.listSubmodules(boundary.canonicalRoot);
  if (!listed.ok) {
    return [];
  }
  const unique = new Set<WorkspacePath>();
  for (const record of listed.value) {
    const absPath = path.resolve(boundary.canonicalRoot, record.path);
    const workspaceRel = boundary.toWorkspacePath(absPath);
    if (workspaceRel.ok) {
      unique.add(workspaceRel.value);
    }
  }
  return [...unique].sort(compareWorkspacePaths);
}

export async function inspectWorkspace(
  input: InspectWorkspaceInput,
): Promise<Result<WorkspaceDoctorReport, WorkspaceError>> {
  const boundaryResult = createWorkspaceBoundary(input.targetPath);
  if (!boundaryResult.ok) {
    return err(mapBoundaryError(boundaryResult.error));
  }
  const boundary = boundaryResult.value;

  let explicitConfigPath: WorkspacePath | undefined;
  if (input.tsconfigPath !== undefined) {
    const resolvedHint = boundary.resolveInside(input.tsconfigPath);
    if (!resolvedHint.ok) {
      return err(mapBoundaryError(resolvedHint.error));
    }
    explicitConfigPath = resolvedHint.value.workspacePath;
  }

  const projectsResult = await detectWorkspaceProjects(
    boundary,
    input.projectDetectors ?? [],
    explicitConfigPath,
  );
  if (!projectsResult.ok) {
    return projectsResult;
  }
  const projects = projectsResult.value;

  let revision: WorkspaceRevision;
  try {
    revision = await computeWorkspaceRevision(boundary);
  } catch {
    return err({
      code: "WORKSPACE_IO_ERROR",
      message: "Failed to compute workspace revision fingerprint.",
    });
  }

  const submodulePaths = await discoverSubmodulePaths(boundary, revision);
  let stackInventory: WorkspaceStackInventory | undefined;
  let unmanagedPaths: readonly WorkspacePath[] = [];
  if (input.includeStackInventory === true) {
    const inventoryResult = scanWorkspaceStackInventory(boundary, projects);
    if (!inventoryResult.ok) {
      return inventoryResult;
    }
    stackInventory = inventoryResult.value;
    unmanagedPaths = inventoryResult.value.unmanagedPaths;
  }

  const checks: readonly WorkspaceHealthCheck[] = [
    {
      id: "workspace_root",
      status: "pass",
      message: `Workspace '${boundary.rootName}' is accessible.`,
    },
    buildProjectsHealthCheck(projects),
    buildGitHealthCheck(revision),
  ];

  return ok({
    descriptor: {
      workspaceId: deriveWorkspaceId(boundary.canonicalRoot),
      name: boundary.rootName,
      projects,
      unmanagedPaths,
      tsconfigPath: projectTransitionalTsconfigPath(projects),
      revision,
      submodulePaths,
      ...(stackInventory !== undefined ? { stackInventory } : {}),
    },
    status: deriveOverallStatus(checks),
    checks,
  });
}
