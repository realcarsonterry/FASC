import fs from "node:fs";
import path from "node:path";
import { Project, ts } from "ts-morph";
import type { Diagnostic, LanguageService, SourceFile, TypeChecker } from "ts-morph";
import type { FsBoundaryError, WorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import {
  computeCompilerOptionsFingerprint,
  extractModuleResolutionConfig,
  sanitizeWorkspacePathsInText,
} from "./pathSanitizer.js";
import type {
  CompilerOptionsFingerprint,
  TsModuleResolutionConfig,
} from "./pathSanitizer.js";
import {
  createReadonlyDependencyFsHost,
  normalizeReadonlyDependencyLookupRoots,
} from "./readonlyDependencyFsHost.js";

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
  getSourceFile(workspacePath: WorkspacePath): SourceFile | null;
  resolveWorkspacePath(sourceFile: SourceFile): WorkspacePath | null;
  getLanguageService(): LanguageService;
  getTypeChecker(): TypeChecker;
  getPreEmitDiagnostics(): readonly Diagnostic[];
  getTypeScriptVersion(): string;
  getCompilerOptionsFingerprint(): CompilerOptionsFingerprint;
  getDependencyContextHash(): string;
  getModuleResolutionConfig(): TsModuleResolutionConfig;
  sanitizeText(text: string): string;
  isDisposed(): boolean;
  dispose(): void;
}

export interface OpenManagedTsProjectOptions {
  readonly boundary: WorkspaceBoundary;
  readonly tsconfigPath?: WorkspacePath;
  readonly readonlyDependencyLookupRoots?: readonly string[];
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
    sourceFile.forget();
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

function hasReadableNodeModulesDir(dirAbs: string): boolean {
  const candidate = path.join(dirAbs, "node_modules");
  try {
    if (!fs.statSync(candidate).isDirectory()) {
      return false;
    }
    fs.accessSync(candidate, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function computeTsDependencyContextHash(
  workspaceRootAbs: string,
  tsconfigDirAbs: string,
  readonlyLookupRoots: readonly string[],
): string {
  const hasDeps =
    readonlyLookupRoots.length > 0 ||
    hasReadableNodeModulesDir(tsconfigDirAbs) ||
    hasReadableNodeModulesDir(workspaceRootAbs);
  return hasDeps ? "node_deps:available" : "node_deps:none";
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
  private fileByWorkspacePath: ReadonlyMap<WorkspacePath, SourceFile>;
  private readonly compilerOptionsFingerprint: CompilerOptionsFingerprint;
  private readonly dependencyContextHash: string;
  private readonly moduleResolutionConfig: TsModuleResolutionConfig;
  private readonly redactedDependencyRoots: readonly string[];
  private disposed = false;

  constructor(
    boundary: WorkspaceBoundary,
    tsconfigPath: WorkspacePath,
    tsconfigAbsolutePath: string,
    project: Project,
    workspaceFiles: readonly ManagedWorkspaceSourceFile[],
    redactedDependencyRoots: readonly string[],
  ) {
    this.boundary = boundary;
    this.tsconfigPath = tsconfigPath;
    this.project = project;
    this.cachedFiles = workspaceFiles;
    this.fileByWorkspacePath = new Map(
      workspaceFiles.map((entry) => [entry.workspacePath, entry.sourceFile]),
    );
    const compilerOptions = project.getCompilerOptions();
    this.compilerOptionsFingerprint = computeCompilerOptionsFingerprint(compilerOptions);
    this.dependencyContextHash = computeTsDependencyContextHash(
      boundary.canonicalRoot,
      path.dirname(tsconfigAbsolutePath),
      redactedDependencyRoots,
    );
    this.moduleResolutionConfig = extractModuleResolutionConfig(
      compilerOptions,
      path.dirname(tsconfigAbsolutePath),
      boundary,
    );
    this.redactedDependencyRoots = redactedDependencyRoots;
  }

  private assertActiveProject(): Project {
    if (this.disposed || this.project === null) {
      throw new Error("ManagedTsProject has already been disposed.");
    }
    return this.project;
  }

  getWorkspaceSourceFiles(): readonly ManagedWorkspaceSourceFile[] {
    this.assertActiveProject();
    return this.cachedFiles;
  }

  getSourceFile(workspacePath: WorkspacePath): SourceFile | null {
    this.assertActiveProject();
    return this.fileByWorkspacePath.get(workspacePath) ?? null;
  }

  resolveWorkspacePath(sourceFile: SourceFile): WorkspacePath | null {
    this.assertActiveProject();
    if (sourceFile.isFromExternalLibrary()) {
      return null;
    }
    const resolved = this.boundary.toWorkspacePath(sourceFile.getFilePath());
    if (!resolved.ok || hasExcludedSegment(resolved.value)) {
      return null;
    }
    return resolved.value;
  }

  getLanguageService(): LanguageService {
    return this.assertActiveProject().getLanguageService();
  }

  getTypeChecker(): TypeChecker {
    return this.assertActiveProject().getTypeChecker();
  }

  getPreEmitDiagnostics(): readonly Diagnostic[] {
    return this.assertActiveProject().getPreEmitDiagnostics();
  }

  getTypeScriptVersion(): string {
    this.assertActiveProject();
    return ts.version;
  }

  getCompilerOptionsFingerprint(): CompilerOptionsFingerprint {
    this.assertActiveProject();
    return this.compilerOptionsFingerprint;
  }

  getDependencyContextHash(): string {
    this.assertActiveProject();
    return this.dependencyContextHash;
  }

  getModuleResolutionConfig(): TsModuleResolutionConfig {
    this.assertActiveProject();
    return this.moduleResolutionConfig;
  }

  sanitizeText(text: string): string {
    return sanitizeWorkspacePathsInText(
      text,
      this.boundary.canonicalRoot,
      this.redactedDependencyRoots,
    );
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
    this.fileByWorkspacePath = new Map();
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

  const canonicalLookupRoots = normalizeReadonlyDependencyLookupRoots(
    options.readonlyDependencyLookupRoots,
  );
  const fileSystem =
    canonicalLookupRoots.length > 0
      ? createReadonlyDependencyFsHost(canonicalLookupRoots)
      : undefined;

  let project: Project | null = null;
  try {
    project = new Project({
      tsConfigFilePath: tsconfigLocation.value.absolutePath,
      skipAddingFilesFromTsConfig: false,
      skipFileDependencyResolution: false,
      ...(fileSystem !== undefined ? { fileSystem } : {}),
    });
    const workspaceFiles = collectWorkspaceFiles(project, options.boundary);
    return ok(
      new ControlledTsProject(
        options.boundary,
        tsconfigLocation.value.workspacePath,
        tsconfigLocation.value.absolutePath,
        project,
        workspaceFiles,
        canonicalLookupRoots,
      ),
    );
  } catch (error: unknown) {
    releaseProjectResources(project);
    return err(classifyInitError(error));
  }
}
