import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { FsBoundaryError, WorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import { createGitClient } from "../../platform/git-cli/gitClient.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { computeWorkspaceRevision } from "./revision.js";
import type {
  InspectWorkspaceInput,
  WorkspaceDoctorReport,
  WorkspaceError,
  WorkspaceHealthCheck,
  WorkspaceHealthStatus,
  WorkspaceRevision,
} from "./types.js";

const DEFAULT_TSCONFIG_FILENAME = "tsconfig.json";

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

function deriveWorkspaceId(canonicalRoot: string): string {
  const normalizedKey =
    process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
  const digest = crypto.createHash("sha256").update(normalizedKey).digest("hex");
  return `ws_${digest.slice(0, 16)}`;
}

interface TsConfigProbeResult {
  readonly tsconfigPath: WorkspacePath | null;
  readonly check: WorkspaceHealthCheck;
}

function probeTsConfig(
  boundary: WorkspaceBoundary,
  explicitTsConfigPath: string | undefined,
): Result<TsConfigProbeResult, WorkspaceError> {
  const candidate = explicitTsConfigPath ?? DEFAULT_TSCONFIG_FILENAME;
  const resolved = boundary.resolveInside(candidate);
  if (!resolved.ok) {
    return err(mapBoundaryError(resolved.error));
  }

  const { absolutePath, workspacePath } = resolved.value;
  if (!fs.existsSync(absolutePath)) {
    return ok({
      tsconfigPath: null,
      check: {
        id: "tsconfig",
        status: "fail",
        message: `TypeScript configuration '${workspacePath}' was not found.`,
      },
    });
  }

  let stats: fs.Stats;
  try {
    stats = fs.statSync(absolutePath);
    if (!stats.isFile()) {
      return ok({
        tsconfigPath: null,
        check: {
          id: "tsconfig",
          status: "fail",
          message: `TypeScript configuration '${workspacePath}' is not a regular file.`,
        },
      });
    }
    fs.accessSync(absolutePath, fs.constants.R_OK);
  } catch {
    return ok({
      tsconfigPath: null,
      check: {
        id: "tsconfig",
        status: "fail",
        message: `TypeScript configuration '${workspacePath}' is not readable.`,
      },
    });
  }

  return ok({
    tsconfigPath: workspacePath,
    check: {
      id: "tsconfig",
      status: "pass",
      message: `Found readable TypeScript configuration at '${workspacePath}'.`,
    },
  });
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

  const tsconfigProbe = probeTsConfig(boundary, input.tsconfigPath);
  if (!tsconfigProbe.ok) {
    return tsconfigProbe;
  }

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

  const checks: readonly WorkspaceHealthCheck[] = [
    {
      id: "workspace_root",
      status: "pass",
      message: `Workspace '${boundary.rootName}' is accessible.`,
    },
    tsconfigProbe.value.check,
    buildGitHealthCheck(revision),
  ];

  return ok({
    descriptor: {
      workspaceId: deriveWorkspaceId(boundary.canonicalRoot),
      name: boundary.rootName,
      tsconfigPath: tsconfigProbe.value.tsconfigPath,
      revision,
      submodulePaths,
    },
    status: deriveOverallStatus(checks),
    checks,
  });
}
