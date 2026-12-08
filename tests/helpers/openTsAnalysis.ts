import type { ProjectUnitDescriptor } from "../../src/languages/contracts/public.js";
import {
  TYPESCRIPT_LANGUAGE_ID,
  createTypeScriptStaticAnalysisProvider,
} from "../../src/languages/typescript/public.js";
import { openAnalysisSession } from "../../src/modules/analysis/public.js";
import type {
  AnalysisError,
  AnalysisSession,
  CapturePublicApiInput,
  ExtractRefactorSliceInput,
  FindReferencesInput,
  ListSymbolsInput,
  PublicApiSnapshot,
  RefactorSliceReport,
  SymbolListReport,
  SymbolReferencesReport,
  TypeDiagnosticsReport,
} from "../../src/modules/analysis/public.js";
import { formatProjectUnitId } from "../../src/shared/languageId.js";
import type { Result } from "../../src/shared/result.js";
import { createWorkspacePath } from "../../src/shared/workspacePath.js";
import type { WorkspacePath } from "../../src/shared/workspacePath.js";

const tsProvider = createTypeScriptStaticAnalysisProvider();

export function buildTestTsProjectUnit(tsconfigPath?: WorkspacePath): ProjectUnitDescriptor {
  const defaultTsconfig = createWorkspacePath("tsconfig.json");
  if (!defaultTsconfig.ok) {
    throw new Error(defaultTsconfig.error.message);
  }
  const configFile = tsconfigPath ?? defaultTsconfig.value;
  const projectIdResult = formatProjectUnitId({
    languageId: TYPESCRIPT_LANGUAGE_ID,
    rootPath: ".",
  });
  if (!projectIdResult.ok) {
    throw new Error(projectIdResult.error.message);
  }
  return {
    projectId: projectIdResult.value,
    language: TYPESCRIPT_LANGUAGE_ID,
    ecosystem: "node",
    displayName: "TypeScript (test)",
    rootPath: ".",
    configFiles: [configFile],
    sourceRoots: ["."],
    manifestPath: null,
    graphGranularity: "file",
  };
}

export interface TestTsSessionInput {
  readonly targetPath: string;
  readonly tsconfigPath?: WorkspacePath;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export async function openTsAnalysisSession(
  input: TestTsSessionInput,
): Promise<Result<AnalysisSession, AnalysisError>> {
  return openAnalysisSession({
    workspaceRootAbs: input.targetPath,
    projectUnit: buildTestTsProjectUnit(input.tsconfigPath),
    provider: tsProvider,
    ...(input.readonlyDependencyLookupRoots !== undefined
      ? { readonlyDependencyLookupRoots: input.readonlyDependencyLookupRoots }
      : {}),
  });
}

async function runWithTsSession<T>(
  input: TestTsSessionInput,
  fn: (session: AnalysisSession) => Promise<Result<T, AnalysisError>>,
): Promise<Result<T, AnalysisError>> {
  const opened = await openTsAnalysisSession(input);
  if (!opened.ok) return opened;
  try {
    return await fn(opened.value);
  } finally {
    await opened.value.dispose();
  }
}

export function listTsSymbols(
  sessionInput: TestTsSessionInput,
  listInput?: ListSymbolsInput,
): Promise<Result<SymbolListReport, AnalysisError>> {
  return runWithTsSession(sessionInput, (session) => session.listSymbols(listInput));
}

export function findTsReferences(
  sessionInput: TestTsSessionInput,
  refInput: FindReferencesInput,
): Promise<Result<SymbolReferencesReport, AnalysisError>> {
  return runWithTsSession(sessionInput, (session) => session.findReferences(refInput));
}

export function captureTsPublicApi(
  sessionInput: TestTsSessionInput,
  apiInput?: CapturePublicApiInput,
): Promise<Result<PublicApiSnapshot, AnalysisError>> {
  return runWithTsSession(sessionInput, (session) => session.capturePublicApi(apiInput));
}

export function collectTsTypeDiagnostics(
  sessionInput: TestTsSessionInput,
): Promise<Result<TypeDiagnosticsReport, AnalysisError>> {
  return runWithTsSession(sessionInput, (session) => session.collectTypeDiagnostics());
}

export function extractTsRefactorSlice(
  sessionInput: TestTsSessionInput,
  sliceInput: ExtractRefactorSliceInput,
): Promise<Result<RefactorSliceReport, AnalysisError>> {
  return runWithTsSession(sessionInput, (session) => session.extractRefactorSlice(sliceInput));
}
