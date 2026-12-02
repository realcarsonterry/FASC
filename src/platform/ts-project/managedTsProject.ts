import fs from "node:fs";
import { Project } from "ts-morph";
import type { SourceFile } from "ts-morph";
import type { FsBoundaryError, WorkspaceBoundary } from "../fs/workspaceBoundary.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";

const DEFAULT_TSCONFIG_FILENAME = "tsconfig.json";

const EXCLUDED_PATH_SEGMENTS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
]);

export type TsProjectErrorCode =
  | "PATH_OUTSIDE_WORKSPACE"
  | "SYMLINK_ESCAPE"
  | "TSCONFIG_NOT_FOUND"
  | "TSCONFIG_INVALID"
  | "TS_PROJECT_INIT_FAILED";

export interface TsProjectError {
  readonly code: TsProjectErrorCode;
  readonly message: string;
}

export interface ManagedWorkspaceSourceFile {
  readonly workspacePath: WorkspacePath;
  readonly sourceFile: SourceFile;
}

export interface ManagedTsProject {
  readonly boundary: WorkspaceBoundary;
  readonly tsconfigPath: WorkspacePath;
  getWorkspaceSourceFiles(): readonly ManagedWorkspaceSourceFile[];
  resolveWorkspacePath(sourceFile: SourceFile): WorkspacePath | null;
  isDisposed(): boolean;
  dispose(): void;
}

export interface OpenManagedTsProjectOptions {
  readonly boundary: WorkspaceBoundary;
  readonly tsconfigPath?: WorkspacePath;
}

function hasExcludedSegment(workspacePath: WorkspacePath): boolean {
  return workspacePath.split("/").some((segment) => EXCLUDED_PATH_SEGMENTS.has(segment));
}

function mapBoundaryError(error: FsBoundaryError): TsProjectError {
  if (error.code === "SYMLINK_ESCAPE") {
    return { code: "SYMLINK_ESCAPE", message: error.message };
  }
  return { code: "PATH_OUTSIDE_WORKSPACE", message: error.message };
}

function releaseProjectResources(project: Project | null): void {
  if (project === null) {
    return;
  }
  for (const sourceFile of project.getSourceFiles()) {
    project.removeSourceFile(sourceFile);
  }
}

function classifyInitError(error: unknown): TsProjectError {
  const detail = error instanceof Error ? error.message : "Unknown TypeScript project error.";
  const lower = detail.toLowerCase();
  if (lower.includes("tsconfig") || lower.includes("json") || lower.includes("compiler option")) {
    return { code: "TSCONFIG_INVALID", message: "Failed to parse or load tsconfig file." };
  }
  return { code: "TS_PROJECT_INIT_FAILED", message: "Failed to initialize TypeScript project." };
}

function resolveTsConfigLocation(
  boundary: WorkspaceBoundary,
  requestedPath: WorkspacePath | undefined,
): Result<{ readonly absolutePath: string; readonly workspacePath: WorkspacePath }, TsProjectError> {
  const candidate = requestedPath ?? DEFAULT_TSCONFIG_FILENAME;
  const resolved = boundary.resolveInside(candidate);
  if (!resolved.ok) {
    return err(mapBoundaryError(resolved.error));
  }
  const { absolutePath, workspacePath } = resolved.value;
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    return err({
      code: "TSCONFIG_NOT_FOUND",
      message: `TypeScript configuration '${workspacePath}' was not found.`,
    });
  }
  return ok({ absolutePath, workspacePath });
}

function collectWorkspaceFiles(
  project: Project,
  boundary: WorkspaceBoundary,
): readonly ManagedWorkspaceSourceFile[] {
  const collected: ManagedWorkspaceSourceFile[] = [];
  for (const sourceFile of project.getSourceFiles()) {
    if (sourceFile.isFromExternalLibrary()) {
      continue;
    }
    const resolved = boundary.toWorkspacePath(sourceFile.getFilePath());
    if (!resolved.ok || hasExcludedSegment(resolved.value)) {
      continue;
    }
    collected.push({ workspacePath: resolved.value, sourceFile });
  }
  collected.sort((left, right) => compareWorkspacePaths(left.workspacePath, right.workspacePath));
  return collected;
}

class ControlledTsProject implements ManagedTsProject {
  readonly boundary: WorkspaceBoundary;
  readonly tsconfigPath: WorkspacePath;
  private project: Project | null;
  private cachedFiles: readonly ManagedWorkspaceSourceFile[];
  private disposed = false;

  constructor(
    boundary: WorkspaceBoundary,
    tsconfigPath: WorkspacePath,
    project: Project,
    workspaceFiles: readonly ManagedWorkspaceSourceFile[],
  ) {
    this.boundary = boundary;
    this.tsconfigPath = tsconfigPath;
    this.project = project;
    this.cachedFiles = workspaceFiles;
  }

  private assertNotDisposed(): void {
    if (this.disposed || this.project === null) {
      throw new Error("ManagedTsProject has already been disposed.");
    }
  }

  getWorkspaceSourceFiles(): readonly ManagedWorkspaceSourceFile[] {
    this.assertNotDisposed();
    return this.cachedFiles;
  }

  resolveWorkspacePath(sourceFile: SourceFile): WorkspacePath | null {
    this.assertNotDisposed();
    if (sourceFile.isFromExternalLibrary()) {
      return null;
    }
    const resolved = this.boundary.toWorkspacePath(sourceFile.getFilePath());
    if (!resolved.ok || hasExcludedSegment(resolved.value)) {
      return null;
    }
    return resolved.value;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const activeProject = this.project;
    this.project = null;
    this.cachedFiles = [];
    releaseProjectResources(activeProject);
  }
}

export function openManagedTsProject(
  options: OpenManagedTsProjectOptions,
): Result<ManagedTsProject, TsProjectError> {
  const tsconfigLocation = resolveTsConfigLocation(options.boundary, options.tsconfigPath);
  if (!tsconfigLocation.ok) {
    return tsconfigLocation;
  }

  let project: Project | null = null;
  try {
    project = new Project({
      tsConfigFilePath: tsconfigLocation.value.absolutePath,
      skipAddingFilesFromTsConfig: false,
      skipFileDependencyResolution: false,
    });
    const workspaceFiles = collectWorkspaceFiles(project, options.boundary);
    return ok(
      new ControlledTsProject(
        options.boundary,
        tsconfigLocation.value.workspacePath,
        project,
        workspaceFiles,
      ),
    );
  } catch (error: unknown) {
    releaseProjectResources(project);
    return err(classifyInitError(error));
  }
}
