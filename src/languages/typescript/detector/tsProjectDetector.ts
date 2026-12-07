import fs from "node:fs";
import path from "node:path";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import type { WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import {
  createLanguageId,
  createProjectRootPath,
  formatProjectUnitId,
  joinProjectRelativePath,
} from "../../../shared/languageId.js";
import type { LanguageId, ProjectRootPath } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  LanguagePortError,
  ProjectDetectionBoundary,
  ProjectDetectorPort,
  ProjectUnitDescriptor,
} from "../../contracts/public.js";

const DEFAULT_TSCONFIG_FILENAME = "tsconfig.json";
const PACKAGE_MANIFEST_FILENAME = "package.json";

function initTypeScriptLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

export const TYPESCRIPT_LANGUAGE_ID: LanguageId = initTypeScriptLanguageId();

function isReadableRegularFile(absolutePath: string): boolean {
  if (!fs.existsSync(absolutePath)) {
    return false;
  }
  try {
    const stats = fs.statSync(absolutePath);
    if (!stats.isFile()) {
      return false;
    }
    fs.accessSync(absolutePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function deriveProjectRootPath(configWorkspacePath: WorkspacePath): ProjectRootPath {
  const dir = path.posix.dirname(configWorkspacePath);
  if (dir === "." || dir === "") {
    return ".";
  }
  const parsed = createProjectRootPath(dir);
  return parsed.ok ? parsed.value : ".";
}

function probeManifestPath(
  boundary: WorkspaceBoundary,
  rootPath: ProjectRootPath,
): WorkspacePath | null {
  const joined = joinProjectRelativePath(rootPath, PACKAGE_MANIFEST_FILENAME);
  if (!joined.ok) {
    return null;
  }
  const resolved = boundary.resolveInside(joined.value);
  if (!resolved.ok) {
    return null;
  }
  return isReadableRegularFile(resolved.value.absolutePath) ? resolved.value.workspacePath : null;
}

function buildDisplayName(rootPath: ProjectRootPath, variant: string | undefined): string {
  const location = rootPath === "." ? "root" : rootPath;
  return variant !== undefined ? `TypeScript (${location} [${variant}])` : `TypeScript (${location})`;
}

function makePortError(
  code: LanguagePortError["code"],
  message: string,
  causeCode?: string,
): LanguagePortError {
  return {
    code,
    languageId: TYPESCRIPT_LANGUAGE_ID,
    message,
    ...(causeCode !== undefined ? { causeCode } : {}),
  };
}

async function detectTypeScriptProjects(
  boundaryInput: ProjectDetectionBoundary,
): Promise<Result<readonly ProjectUnitDescriptor[], LanguagePortError>> {
  const wsBoundaryResult = createWorkspaceBoundary(boundaryInput.workspaceRootAbs);
  if (!wsBoundaryResult.ok) {
    return err(
      makePortError(
        "PROJECT_DETECTION_FAILED",
        wsBoundaryResult.error.message,
        wsBoundaryResult.error.code,
      ),
    );
  }

  const wsBoundary = wsBoundaryResult.value;
  const candidateConfig = boundaryInput.hints?.explicitConfigPath ?? DEFAULT_TSCONFIG_FILENAME;
  const resolvedConfig = wsBoundary.resolveInside(candidateConfig);
  if (!resolvedConfig.ok) {
    return err(
      makePortError("INVALID_INPUT", resolvedConfig.error.message, resolvedConfig.error.code),
    );
  }

  if (!isReadableRegularFile(resolvedConfig.value.absolutePath)) {
    return ok([]);
  }

  const configWorkspacePath = resolvedConfig.value.workspacePath;
  const rootPath = deriveProjectRootPath(configWorkspacePath);
  const fileName = path.posix.basename(configWorkspacePath);
  const variant = fileName !== DEFAULT_TSCONFIG_FILENAME ? fileName : undefined;
  const projectIdResult = formatProjectUnitId({
    languageId: TYPESCRIPT_LANGUAGE_ID,
    rootPath,
    ...(variant !== undefined ? { variant } : {}),
  });
  if (!projectIdResult.ok) {
    return err(
      makePortError(
        "PROJECT_DETECTION_FAILED",
        projectIdResult.error.message,
        projectIdResult.error.code,
      ),
    );
  }

  const manifestPath = probeManifestPath(wsBoundary, rootPath);
  const unit: ProjectUnitDescriptor = {
    projectId: projectIdResult.value,
    language: TYPESCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    displayName: buildDisplayName(rootPath, variant),
    rootPath,
    configFiles: [configWorkspacePath],
    sourceRoots: [rootPath],
    manifestPath,
    graphGranularity: "file",
  };
  return ok([unit]);
}

export function createTypeScriptProjectDetector(): ProjectDetectorPort {
  return {
    languageId: TYPESCRIPT_LANGUAGE_ID,
    executionTier: "tier0_static",
    detectProjects: (boundary) => detectTypeScriptProjects(boundary),
  };
}
