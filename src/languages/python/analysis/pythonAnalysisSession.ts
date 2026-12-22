import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type {
  CaptureUnifiedPublicApiInput,
  ExtractSliceFactsInput,
  FindRawReferencesInput,
  LanguageAnalysisFactsSession,
  LanguagePortError,
  ListRawSymbolsInput,
  OpenLanguageSessionInput,
  RawAnalyzedFileFact,
  RawProjectAnalysisFacts,
  StaticAnalysisProviderPort,
  UnifiedPublicApiSnapshot,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import { openPythonProjectContext } from "../runtime/pythonProjectContext.js";
import type { PythonProjectContext } from "../runtime/pythonProjectContext.js";
import {
  measurePythonFileComplexity,
  scanPythonFileEscapeHatches,
} from "./pythonComplexityAndEscapeHatches.js";
import { extractPythonImportFacts } from "./pythonImportFactExtractor.js";
import type { PythonImportFactsResult } from "./pythonImportFactExtractor.js";
import {
  extractPythonSliceFacts,
  findPythonSymbolReferences,
  listPythonRawSymbols,
} from "./pythonSymbolAndSliceFacts.js";
import { discoverPythonRelatedTestsByFile } from "./pythonTestDiscovery.js";
import { scanPythonProjectUnknowns } from "./pythonUnknownScanner.js";

const PYTHON_L1_LIMITATIONS: readonly string[] = [
  "Python L1 static analysis uses zero-execution Tree-sitter WASM AST parsing and does not invoke a Python interpreter during read-only analysis.",
  "Symbol reference resolution in L1 is AST/import-based (partial) and does not perform dynamic duck-typing or runtime metaprogramming inference.",
  "Python Public API snapshot is based on static Tree-sitter AST signatures (__all__ or top-level non-_ exports) and does not resolve runtime dynamic assignments or type-alias reduction.",
  "Files inside ignored environments and caches (.venv, venv, __pycache__, .mypy_cache, .pytest_cache, build, dist, *.egg-info) are excluded.",
];

export type PythonPublicApiCaptureFn = (
  context: PythonProjectContext,
  input?: CaptureUnifiedPublicApiInput,
) => Result<UnifiedPublicApiSnapshot, LanguagePortError>;

export interface PythonStaticAnalysisProviderOptions {
  readonly capturePublicApi?: PythonPublicApiCaptureFn;
}

interface CachedPythonFacts {
  readonly rawFacts: RawProjectAnalysisFacts;
  readonly importFacts: PythonImportFactsResult;
}

function collectPythonFacts(context: PythonProjectContext): CachedPythonFacts {
  const importFacts = extractPythonImportFacts(context);
  const fileComplexity = context.files.map((file) => measurePythonFileComplexity(file));
  const complexityByPath = new Map(fileComplexity.map((item) => [item.file, item]));

  const files: RawAnalyzedFileFact[] = context.files.map((file) => ({
    path: file.workspacePath,
    effectiveLines: complexityByPath.get(file.workspacePath)?.effectiveLines ?? 0,
    isTestFile: file.isTestFile,
  }));

  const escapeHatches = context.files.flatMap((file) => scanPythonFileEscapeHatches(file));
  const unknowns = scanPythonProjectUnknowns(context, importFacts.unresolvedUnknowns);
  const relatedTestsByFile = discoverPythonRelatedTestsByFile(context, importFacts.dependencies);

  const rawFacts: RawProjectAnalysisFacts = {
    languageId: context.projectUnit.language,
    projectId: context.projectUnit.projectId,
    graphGranularity: context.projectUnit.graphGranularity,
    files,
    dependencies: importFacts.dependencies,
    unknowns,
    escapeHatches,
    fileComplexity,
    relatedTestsByFile,
    limitations: PYTHON_L1_LIMITATIONS,
  };

  return { rawFacts, importFacts };
}

function createPythonAnalysisFactsSession(
  context: PythonProjectContext,
  capturePublicApiFn?: PythonPublicApiCaptureFn,
): LanguageAnalysisFactsSession {
  let cached: CachedPythonFacts | null = null;
  let disposed = false;

  const ensureOpen = (): void => {
    if (disposed) {
      throw new Error("Python analysis session has already been disposed.");
    }
  };

  const getOrCollect = (): CachedPythonFacts => {
    ensureOpen();
    if (cached === null) {
      cached = collectPythonFacts(context);
    }
    return cached;
  };

  return {
    languageId: context.projectUnit.language,
    projectId: context.projectUnit.projectId,

    async extractProjectFacts() {
      return Promise.resolve(ok(getOrCollect().rawFacts));
    },

    async extractSliceFacts(input: ExtractSliceFactsInput) {
      const data = getOrCollect();
      return Promise.resolve(
        extractPythonSliceFacts({
          context,
          input,
          importRecords: data.importFacts.records,
          unknowns: data.rawFacts.unknowns,
          relatedTestsByFile: data.rawFacts.relatedTestsByFile,
          limitations: data.rawFacts.limitations,
        }),
      );
    },

    async listSymbols(input?: ListRawSymbolsInput) {
      ensureOpen();
      return Promise.resolve(ok(listPythonRawSymbols(context, input)));
    },

    async findReferences(input: FindRawReferencesInput) {
      const data = getOrCollect();
      return Promise.resolve(
        findPythonSymbolReferences(context, data.importFacts.records, input),
      );
    },

    async capturePublicApi(input?: CaptureUnifiedPublicApiInput) {
      ensureOpen();
      if (capturePublicApiFn === undefined) {
        return Promise.resolve(
          err({
            code: "ANALYSIS_FAILED",
            languageId: PYTHON_LANGUAGE_ID,
            message: "Python Public API snapshot provider was not wired into this session.",
          }),
        );
      }
      return Promise.resolve(capturePublicApiFn(context, input));
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      cached = null;
      context.dispose();
      await Promise.resolve();
    },
  };
}

const PYTHON_FACT_CONTEXT_FINGERPRINT = "py-facts=2.0";

export function createPythonStaticAnalysisProvider(
  runtime: TreeSitterRuntime,
  options?: PythonStaticAnalysisProviderOptions,
): StaticAnalysisProviderPort {
  return {
    languageId: PYTHON_LANGUAGE_ID,
    executionTier: "tier0_static",
    factContextFingerprint: PYTHON_FACT_CONTEXT_FINGERPRINT,
    async openSession(
      input: OpenLanguageSessionInput,
    ): Promise<Result<LanguageAnalysisFactsSession, LanguagePortError>> {
      const contextResult = await openPythonProjectContext({
        workspaceRootAbs: input.workspaceRootAbs,
        projectUnit: input.projectUnit,
        runtime,
      });
      if (!contextResult.ok) {
        return err({
          code: "SESSION_OPEN_FAILED",
          languageId: PYTHON_LANGUAGE_ID,
          ...(contextResult.error.causeCode !== undefined
            ? { causeCode: contextResult.error.causeCode }
            : {}),
          message: contextResult.error.message,
        });
      }
      return ok(createPythonAnalysisFactsSession(contextResult.value, options?.capturePublicApi));
    },
  };
}
