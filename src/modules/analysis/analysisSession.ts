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
import { captureProjectArchitectureFitness } from "./captureArchitectureFitness.js";
import { captureProjectPublicApi } from "./capturePublicApi.js";
import { collectProjectTypeDiagnostics } from "./collectTypeDiagnostics.js";
import { discoverRelatedTestsByFile } from "./discoverRelatedTests.js";
import type { ArchitectureFitnessSnapshot } from "./domain/fitnessTypes.js";
import type {
  CapturePublicApiInput,
  FindReferencesInput,
  ListSymbolsInput,
  PublicApiSnapshot,
  SymbolListReport,
  SymbolReferencesReport,
  TypeDiagnosticsReport,
} from "./domain/inspectionTypes.js";
import type {
  ExtractRefactorSliceInput,
  RefactorSliceReport,
} from "./domain/refactorSliceTypes.js";
import type { DependencyGraphReport, UnknownScanReport } from "./domain/types.js";
import { extractDependencyGraph } from "./extractDependencyGraph.js";
import { extractProjectRefactorSlice } from "./extractRefactorSlice.js";
import { findSymbolReferences } from "./findReferences.js";
import { listProjectSymbols } from "./inspectSymbols.js";
import { scanProjectUnknowns } from "./scanUnknowns.js";

export type AnalysisErrorCode =
  | "WORKSPACE_ROOT_NOT_FOUND"
  | "WORKSPACE_ROOT_NOT_DIRECTORY"
  | "PATH_OUTSIDE_WORKSPACE"
  | "SYMLINK_ESCAPE"
  | "TSCONFIG_NOT_FOUND"
  | "TSCONFIG_INVALID"
  | "TS_PROJECT_INIT_FAILED"
  | "INVALID_SYMBOL_ID"
  | "SYMBOL_NOT_FOUND"
  | "INVALID_PAGINATION"
  | "PUBLIC_API_ENTRY_NOT_FOUND"
  | "FILE_NOT_IN_PROJECT"
  | "INVALID_SLICE_LIMIT";

export interface AnalysisError {
  readonly code: AnalysisErrorCode;
  readonly message: string;
}

export interface OpenAnalysisSessionInput {
  readonly targetPath: string;
  readonly tsconfigPath?: WorkspacePath;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface AnalysisSession {
  analyzeDependencyGraph(): DependencyGraphReport;
  scanUnknowns(): UnknownScanReport;
  listSymbols(input?: ListSymbolsInput): Result<SymbolListReport, AnalysisError>;
  findReferences(input: FindReferencesInput): Result<SymbolReferencesReport, AnalysisError>;
  capturePublicApi(input?: CapturePublicApiInput): Result<PublicApiSnapshot, AnalysisError>;
  collectTypeDiagnostics(): TypeDiagnosticsReport;
  captureArchitectureFitness(precomputedGraph?: DependencyGraphReport): ArchitectureFitnessSnapshot;
  discoverRelatedTests(
    precomputedGraph?: DependencyGraphReport,
  ): Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>;
  extractRefactorSlice(
    input: ExtractRefactorSliceInput,
  ): Result<RefactorSliceReport, AnalysisError>;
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
    listSymbols: (input) => listProjectSymbols(managedProject, input),
    findReferences: (input) => findSymbolReferences(managedProject, input),
    capturePublicApi: (input) => captureProjectPublicApi(managedProject, input),
    collectTypeDiagnostics: () => collectProjectTypeDiagnostics(managedProject),
    captureArchitectureFitness: (graph) =>
      captureProjectArchitectureFitness(managedProject, graph),
    discoverRelatedTests: (graph) =>
      discoverRelatedTestsByFile(managedProject, graph ?? extractDependencyGraph(managedProject)),
    extractRefactorSlice: (input) => extractProjectRefactorSlice(managedProject, input),
    dispose: () => {
      managedProject.dispose();
    },
  };
}

function runWithSessionResult<T>(
  input: OpenAnalysisSessionInput,
  execute: (session: AnalysisSession) => Result<T, AnalysisError>,
): Result<T, AnalysisError> {
  const opened = openAnalysisSession(input);
  if (!opened.ok) {
    return opened;
  }

  const session = opened.value;
  let hasPrimaryError = false;
  try {
    return execute(session);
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

  const projectOptions: OpenManagedTsProjectOptions = {
    boundary: boundaryResult.value,
    ...(input.tsconfigPath !== undefined ? { tsconfigPath: input.tsconfigPath } : {}),
    ...(input.readonlyDependencyLookupRoots !== undefined
      ? { readonlyDependencyLookupRoots: input.readonlyDependencyLookupRoots }
      : {}),
  };

  const projectResult = openManagedTsProject(projectOptions);
  if (!projectResult.ok) {
    return err(mapTsProjectError(projectResult.error));
  }

  return ok(createSessionFromProject(projectResult.value));
}

export function analyzeDependencyGraph(
  input: OpenAnalysisSessionInput,
): Result<DependencyGraphReport, AnalysisError> {
  return runWithSessionResult(input, (session) => ok(session.analyzeDependencyGraph()));
}

export function scanUnknowns(
  input: OpenAnalysisSessionInput,
): Result<UnknownScanReport, AnalysisError> {
  return runWithSessionResult(input, (session) => ok(session.scanUnknowns()));
}

export function listSymbols(
  sessionInput: OpenAnalysisSessionInput,
  listInput?: ListSymbolsInput,
): Result<SymbolListReport, AnalysisError> {
  return runWithSessionResult(sessionInput, (session) => session.listSymbols(listInput));
}

export function findReferences(
  sessionInput: OpenAnalysisSessionInput,
  refInput: FindReferencesInput,
): Result<SymbolReferencesReport, AnalysisError> {
  return runWithSessionResult(sessionInput, (session) => session.findReferences(refInput));
}

export function capturePublicApi(
  sessionInput: OpenAnalysisSessionInput,
  apiInput?: CapturePublicApiInput,
): Result<PublicApiSnapshot, AnalysisError> {
  return runWithSessionResult(sessionInput, (session) => session.capturePublicApi(apiInput));
}

export function collectTypeDiagnostics(
  sessionInput: OpenAnalysisSessionInput,
): Result<TypeDiagnosticsReport, AnalysisError> {
  return runWithSessionResult(sessionInput, (session) => ok(session.collectTypeDiagnostics()));
}

export function captureArchitectureFitness(
  sessionInput: OpenAnalysisSessionInput,
): Result<ArchitectureFitnessSnapshot, AnalysisError> {
  return runWithSessionResult(sessionInput, (session) => ok(session.captureArchitectureFitness()));
}

export function extractRefactorSlice(
  sessionInput: OpenAnalysisSessionInput,
  sliceInput: ExtractRefactorSliceInput,
): Result<RefactorSliceReport, AnalysisError> {
  return runWithSessionResult(sessionInput, (session) => session.extractRefactorSlice(sliceInput));
}
