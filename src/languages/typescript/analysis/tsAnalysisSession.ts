import type {
  CaptureUnifiedPublicApiInput,
  ExtractSliceFactsInput,
  FindRawReferencesInput,
  LanguageAnalysisFactsSession,
  LanguagePortError,
  ListRawSymbolsInput,
  OpenLanguageSessionInput,
  ProjectUnitDescriptor,
  RawProjectAnalysisFacts,
  StaticAnalysisProviderPort,
} from "../../contracts/public.js";
import { createWorkspaceBoundary } from "../../../platform/fs/workspaceBoundary.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { openManagedTsProject } from "../runtime/managedTsProject.js";
import type { ManagedTsProject, OpenManagedTsProjectOptions } from "../runtime/managedTsProject.js";
import { measureTsFileComplexity } from "./tsComplexityCollector.js";
import { extractTsDependencyFacts } from "./tsDependencyFactExtractor.js";
import { collectTsTypeDiagnostics } from "./tsDiagnosticsCollector.js";
import { scanTsSourceFileEscapeHatches } from "./tsEscapeHatchScanner.js";
import {
  TS_PUBLIC_API_IDENTITY_VERSION,
  captureTsPublicApiSnapshot,
} from "./tsPublicApiCollector.js";
import { discoverTsRelatedTestsByFile } from "./tsRelatedTestDiscovery.js";
import { extractTsSliceFacts } from "./tsSliceFactCollector.js";
import { findTsSymbolReferences, listTsRawSymbols } from "./tsSymbolsCollector.js";
import { scanTsProjectUnknowns } from "./tsUnknownScanner.js";

const TS_ANALYSIS_LIMITATIONS: readonly string[] = [
  "Static TypeScript AST analysis does not execute target code and cannot guarantee detection of all runtime dynamic behaviors (such as Proxy traps, reflection, aliased eval/Function references, or runtime monkey-patching).",
  "Only TypeScript files resolved within the workspace boundary and tsconfig scope are analyzed; files excluded by tsconfig or located in node_modules/dist/build/coverage are omitted.",
  "Hotspot scores are deterministic heuristic rankings derived from raw metrics (effectiveLines, fanIn, fanOut, inCycle) and should be interpreted alongside the raw metrics.",
];

function resolveTsLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID: LanguageId = resolveTsLanguageId();

function collectRawProjectFacts(
  managedProject: ManagedTsProject,
  projectUnit: ProjectUnitDescriptor,
): RawProjectAnalysisFacts {
  const { files, dependencies } = extractTsDependencyFacts(managedProject);
  const workspaceSourceFiles = managedProject.getWorkspaceSourceFiles();
  const escapeHatches = workspaceSourceFiles.flatMap(({ workspacePath, sourceFile }) =>
    scanTsSourceFileEscapeHatches(workspacePath, sourceFile),
  );
  const fileComplexity = workspaceSourceFiles.map(({ workspacePath, sourceFile }) =>
    measureTsFileComplexity(workspacePath, sourceFile),
  );
  const unknowns = scanTsProjectUnknowns(managedProject);
  const relatedTestsByFile = discoverTsRelatedTestsByFile(
    managedProject,
    files.map((item) => item.path),
    dependencies,
  );

  return {
    languageId: projectUnit.language,
    projectId: projectUnit.projectId,
    graphGranularity: projectUnit.graphGranularity,
    files,
    dependencies,
    unknowns,
    escapeHatches,
    fileComplexity,
    relatedTestsByFile,
    limitations: TS_ANALYSIS_LIMITATIONS,
  };
}

function capturePublicApiForSession(
  managedProject: ManagedTsProject,
  projectUnit: ProjectUnitDescriptor,
  input: CaptureUnifiedPublicApiInput | undefined,
) {
  return captureTsPublicApiSnapshot(
    managedProject,
    projectUnit.language,
    projectUnit.projectId,
    projectUnit.rootPath,
    input,
  );
}

function createTsAnalysisFactsSession(
  managedProject: ManagedTsProject,
  projectUnit: ProjectUnitDescriptor,
): LanguageAnalysisFactsSession {
  let cachedFacts: RawProjectAnalysisFacts | null = null;
  let disposed = false;

  const ensureOpen = (): void => {
    if (disposed) {
      throw new Error("TypeScript analysis session has already been disposed.");
    }
  };

  const getOrExtractFacts = (): RawProjectAnalysisFacts => {
    ensureOpen();
    if (cachedFacts === null) {
      cachedFacts = collectRawProjectFacts(managedProject, projectUnit);
    }
    return cachedFacts;
  };

  return {
    languageId: projectUnit.language,
    projectId: projectUnit.projectId,

    async extractProjectFacts() {
      return Promise.resolve(ok(getOrExtractFacts()));
    },

    async extractSliceFacts(input: ExtractSliceFactsInput) {
      const facts = getOrExtractFacts();
      return Promise.resolve(
        extractTsSliceFacts({
          managedProject,
          projectUnit,
          input,
          knownFiles: facts.files.map((item) => item.path),
          dependencies: facts.dependencies,
        }),
      );
    },

    async listSymbols(input?: ListRawSymbolsInput) {
      ensureOpen();
      return Promise.resolve(ok(listTsRawSymbols(managedProject, input)));
    },

    async findReferences(input: FindRawReferencesInput) {
      ensureOpen();
      return Promise.resolve(findTsSymbolReferences(managedProject, projectUnit.language, input));
    },

    async capturePublicApi(input?: CaptureUnifiedPublicApiInput) {
      ensureOpen();
      return Promise.resolve(capturePublicApiForSession(managedProject, projectUnit, input));
    },

    async collectBuiltinTypeDiagnostics() {
      ensureOpen();
      return Promise.resolve(
        ok(collectTsTypeDiagnostics(managedProject, projectUnit.language, projectUnit.projectId)),
      );
    },

    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;
      cachedFacts = null;
      managedProject.dispose();
      await Promise.resolve();
    },
  };
}

export function createTypeScriptStaticAnalysisProvider(): StaticAnalysisProviderPort {
  return {
    languageId: TS_LANGUAGE_ID,
    executionTier: "tier0_static",
    factContextFingerprint: TS_PUBLIC_API_IDENTITY_VERSION,
    async openSession(
      input: OpenLanguageSessionInput,
    ): Promise<Result<LanguageAnalysisFactsSession, LanguagePortError>> {
      const boundaryResult = createWorkspaceBoundary(input.workspaceRootAbs);
      if (!boundaryResult.ok) {
        return err({
          code: "SESSION_OPEN_FAILED",
          languageId: TS_LANGUAGE_ID,
          causeCode: boundaryResult.error.code,
          message: boundaryResult.error.message,
        });
      }

      const tsconfigPath = input.projectUnit.configFiles[0];
      const projectOptions: OpenManagedTsProjectOptions = {
        boundary: boundaryResult.value,
        ...(tsconfigPath !== undefined ? { tsconfigPath } : {}),
        ...(input.readonlyDependencyLookupRoots !== undefined
          ? { readonlyDependencyLookupRoots: input.readonlyDependencyLookupRoots }
          : {}),
      };

      const projectResult = openManagedTsProject(projectOptions);
      if (!projectResult.ok) {
        return err({
          code: "SESSION_OPEN_FAILED",
          languageId: TS_LANGUAGE_ID,
          causeCode: projectResult.error.code,
          message: projectResult.error.message,
        });
      }

      return Promise.resolve(ok(createTsAnalysisFactsSession(projectResult.value, input.projectUnit)));
    },
  };
}
