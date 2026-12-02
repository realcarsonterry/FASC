import { createWorkspaceBoundary } from "../../platform/fs/workspaceBoundary.js";
import type { FsBoundaryError } from "../../platform/fs/workspaceBoundary.js";
import { openManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type {
  ManagedTsProject,
  OpenManagedTsProjectOptions,
  TsProjectError,
} from "../../platform/ts-project/managedTsProject.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { DependencyGraphReport, UnknownScanReport } from "./domain/types.js";
import { extractDependencyGraph } from "./extractDependencyGraph.js";
import { scanProjectUnknowns } from "./scanUnknowns.js";

export type AnalysisErrorCode =
  | "WORKSPACE_ROOT_NOT_FOUND"
  | "WORKSPACE_ROOT_NOT_DIRECTORY"
  | "PATH_OUTSIDE_WORKSPACE"
  | "SYMLINK_ESCAPE"
  | "TSCONFIG_NOT_FOUND"
  | "TSCONFIG_INVALID"
  | "TS_PROJECT_INIT_FAILED";

export interface AnalysisError {
  readonly code: AnalysisErrorCode;
  readonly message: string;
}

export interface OpenAnalysisSessionInput {
  readonly targetPath: string;
  readonly tsconfigPath?: WorkspacePath;
}

export interface AnalysisSession {
  analyzeDependencyGraph(): DependencyGraphReport;
  scanUnknowns(): UnknownScanReport;
  dispose(): void;
}

function mapBoundaryError(error: FsBoundaryError): AnalysisError {
  switch (error.code) {
    case "WORKSPACE_ROOT_NOT_FOUND":
      return { code: "WORKSPACE_ROOT_NOT_FOUND", message: error.message };
    case "WORKSPACE_ROOT_NOT_DIRECTORY":
      return { code: "WORKSPACE_ROOT_NOT_DIRECTORY", message: error.message };
    case "SYMLINK_ESCAPE":
      return { code: "SYMLINK_ESCAPE", message: error.message };
    case "PATH_OUTSIDE_WORKSPACE":
    case "INVALID_WORKSPACE_PATH":
      return { code: "PATH_OUTSIDE_WORKSPACE", message: error.message };
    case "FS_IO_ERROR":
      return { code: "TS_PROJECT_INIT_FAILED", message: error.message };
  }
}

function mapTsProjectError(error: TsProjectError): AnalysisError {
  return { code: error.code, message: error.message };
}

function createSessionFromProject(managedProject: ManagedTsProject): AnalysisSession {
  return {
    analyzeDependencyGraph: () => extractDependencyGraph(managedProject),
    scanUnknowns: () => scanProjectUnknowns(managedProject),
    dispose: () => {
      managedProject.dispose();
    },
  };
}

function runWithSession<T>(
  input: OpenAnalysisSessionInput,
  execute: (session: AnalysisSession) => T,
): Result<T, AnalysisError> {
  const opened = openAnalysisSession(input);
  if (!opened.ok) {
    return opened;
  }

  const session = opened.value;
  let hasPrimaryError = false;
  try {
    return ok(execute(session));
  } catch (error: unknown) {
    hasPrimaryError = true;
    throw error;
  } finally {
    try {
      session.dispose();
    } catch (disposeError: unknown) {
      if (!hasPrimaryError) {
        throw disposeError;
      }
    }
  }
}

export function openAnalysisSession(
  input: OpenAnalysisSessionInput,
): Result<AnalysisSession, AnalysisError> {
  const boundaryResult = createWorkspaceBoundary(input.targetPath);
  if (!boundaryResult.ok) {
    return err(mapBoundaryError(boundaryResult.error));
  }

  const projectOptions: OpenManagedTsProjectOptions =
    input.tsconfigPath !== undefined
      ? { boundary: boundaryResult.value, tsconfigPath: input.tsconfigPath }
      : { boundary: boundaryResult.value };

  const projectResult = openManagedTsProject(projectOptions);
  if (!projectResult.ok) {
    return err(mapTsProjectError(projectResult.error));
  }

  return ok(createSessionFromProject(projectResult.value));
}

export function analyzeDependencyGraph(
  input: OpenAnalysisSessionInput,
): Result<DependencyGraphReport, AnalysisError> {
  return runWithSession(input, (session) => session.analyzeDependencyGraph());
}

export function scanUnknowns(
  input: OpenAnalysisSessionInput,
): Result<UnknownScanReport, AnalysisError> {
  return runWithSession(input, (session) => session.scanUnknowns());
}
