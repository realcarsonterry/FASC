import type { TreeSitterRuntime } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { parseSymbolId } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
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
  RawSliceFacts,
  RawSymbolReferencesResult,
  RawSymbolSummary,
  StaticAnalysisProviderPort,
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
  UnifiedPublicApiSnapshot,
  UnifiedResidualUnknown,
} from "../../contracts/public.js";
import {
  GO_UNKNOWN_CONDITION,
  formatGoBuildSelectionFingerprint,
  normalizeGoBuildConditions,
} from "../runtime/buildConstraints.js";
import type { GoBuildConditionsInput } from "../runtime/buildConstraints.js";
import { GO_LANGUAGE_ID, makeGoError } from "../runtime/goModParser.js";
import { openGoProjectContext } from "../runtime/goProjectContext.js";
import type { GoProjectContext } from "../runtime/goProjectContext.js";
import {
  collectGoEscapeHatches,
  collectGoFileComplexity,
} from "./goComplexityAndEscapeHatches.js";
import { extractGoImportFacts } from "./goImportFactExtractor.js";
import type { GoImportExtractionResult } from "./goImportFactExtractor.js";
import { buildGoRawSliceFacts } from "./goSymbolAndSliceFacts.js";
import {
  extractGoFileSymbols,
  findGoSymbolReferences,
} from "./goSymbolExtractor.js";
import type { ExtractedGoSymbolRecord } from "./goSymbolExtractor.js";
import {
  discoverGoRelatedTestsForFile,
  discoverGoRelatedTestsMap,
} from "./goTestDiscovery.js";
import { scanGoFileUnknowns } from "./goUnknownScanner.js";

export type GoPublicApiCaptureFn = (
  context: GoProjectContext,
  input?: CaptureUnifiedPublicApiInput,
) => Result<UnifiedPublicApiSnapshot, LanguagePortError>;

export interface GoStaticAnalysisOptions {
  readonly capturePublicApi: GoPublicApiCaptureFn;
  readonly buildConditions?: GoBuildConditionsInput;
}

const GO_L1_LIMITATIONS: readonly string[] = [
  "Go Tier 0 static analysis parses .go files with Tree-sitter WASM without invoking the go compiler; build participation is decided statically from GOOS/GOARCH/tags/cgo/platform file names and external module types are not evaluated.",
  "Go dependency graph edges are modeled as first-class package dependencies (file -> package / package -> package); exact file-to-file import impact is incomplete at Tier 0 and same-package .go files are never reported as intra-package file cycles.",
  "Legacy // +build lines with trailing // comments are ignored per go/build rules, and any disagreement between //go:build and // +build marks build participation unresolved.",
];

interface GoSessionCache {
  importFacts: GoImportExtractionResult | null;
  projectFacts: RawProjectAnalysisFacts | null;
  allSymbols: readonly ExtractedGoSymbolRecord[] | null;
  disposed: boolean;
}

function getImportFacts(context: GoProjectContext, cache: GoSessionCache): GoImportExtractionResult {
  if (cache.importFacts === null) {
    cache.importFacts = extractGoImportFacts(context);
  }
  return cache.importFacts;
}

function getAllSymbolRecords(
  context: GoProjectContext,
  cache: GoSessionCache,
): readonly ExtractedGoSymbolRecord[] {
  if (cache.allSymbols === null) {
    cache.allSymbols = context.files.flatMap((file) => extractGoFileSymbols(file));
  }
  return cache.allSymbols;
}

function buildGoLimitations(
  context: GoProjectContext,
  explicitBuildConditions?: GoBuildConditionsInput,
): readonly string[] {
  const limitations = [...GO_L1_LIMITATIONS];
  const cond = context.buildSelection.conditions;
  const usedHostDefaults =
    explicitBuildConditions?.goos === undefined ||
    explicitBuildConditions?.goarch === undefined ||
    explicitBuildConditions?.cgoEnabled === undefined;
  if (usedHostDefaults) {
    limitations.push(
      `Go build selection used implicit defaults (${context.buildSelection.fingerprint}; cgoEnabled=${cond.cgoEnabled ? "true" : "false"} assumed without probing a C toolchain or invoking 'go env'); supply explicit buildConditions/tags when targeting another platform or cgo=0.`,
    );
  }
  if (cond.goos === GO_UNKNOWN_CONDITION || cond.goarch === GO_UNKNOWN_CONDITION) {
    limitations.push(
      `Host Go build condition could not be mapped cleanly (goos=${cond.goos}, goarch=${cond.goarch}); platform-constrained files may be unresolved until explicit GOOS/GOARCH are provided.`,
    );
  }
  if (context.truncated) {
    limitations.push("Go file scanner reached the maximum file bound; analysis reflects a bounded prefix.");
  }
  const unresolved = context.buildSelection.unresolvedConditions;
  if (unresolved.length > 0) {
    limitations.push(
      `Go build participation could not be statically confirmed for ${context.buildSelection.unresolvedPaths.length} file(s); they stay in read-only analysis and any write operation depending on this evidence is blocked: ${unresolved.join(" | ")}`,
    );
  }
  return limitations;
}

function computeProjectFacts(
  context: GoProjectContext,
  cache: GoSessionCache,
  explicitBuildConditions?: GoBuildConditionsInput,
): RawProjectAnalysisFacts {
  if (cache.projectFacts !== null) return cache.projectFacts;
  const importFacts = getImportFacts(context, cache);
  const files: RawAnalyzedFileFact[] = [];
  const fileComplexity: UnifiedFileComplexityMetrics[] = [];
  const escapeHatches: UnifiedEscapeHatchFinding[] = [];
  const unknowns: UnifiedResidualUnknown[] = [...importFacts.unresolvedUnknowns];

  for (const file of context.files) {
    const cx = collectGoFileComplexity(file);
    fileComplexity.push(cx);
    files.push({
      path: file.workspacePath,
      effectiveLines: cx.effectiveLines,
      isTestFile: file.isTestFile,
      packageId: file.graphPackageId,
    });
    escapeHatches.push(...collectGoEscapeHatches(file));
    unknowns.push(...scanGoFileUnknowns(file, importFacts.importsByFile.get(file.workspacePath) ?? []));
  }

  const limitations = buildGoLimitations(context, explicitBuildConditions);

  const computed: RawProjectAnalysisFacts = {
    languageId: GO_LANGUAGE_ID,
    projectId: context.projectUnit.projectId,
    graphGranularity: "package",
    files,
    dependencies: importFacts.dependencies,
    packageDependencies: importFacts.packageDependencies,
    unknowns,
    escapeHatches,
    fileComplexity,
    relatedTestsByFile: discoverGoRelatedTestsMap(context),
    limitations,
  };
  cache.projectFacts = computed;
  return computed;
}

function runExtractSliceFacts(
  context: GoProjectContext,
  cache: GoSessionCache,
  input: ExtractSliceFactsInput,
  explicitBuildConditions?: GoBuildConditionsInput,
): Result<RawSliceFacts, LanguagePortError> {
  const targetFile = context.fileByPath.get(input.file);
  if (targetFile === undefined) {
    return err(
      makeGoError("FILE_NOT_IN_PROJECT", `Go file '${input.file}' is not part of project '${context.projectUnit.projectId}'.`),
    );
  }

  let focusSymbolId: SymbolId | null = null;
  if (input.symbolId !== undefined) {
    const parsedId = parseSymbolId(input.symbolId);
    if (!parsedId.ok) {
      return err(makeGoError("INVALID_INPUT", parsedId.error.message));
    }
    const match = extractGoFileSymbols(targetFile).find(
      (item) => item.summary.symbolId === parsedId.value.raw,
    );
    if (match === undefined) {
      return err(
        makeGoError("SYMBOL_NOT_FOUND", `Symbol '${input.symbolId}' was not found in '${input.file}'.`),
      );
    }
    focusSymbolId = match.summary.symbolId;
  }

  const importFacts = getImportFacts(context, cache);
  const fileImports = importFacts.importsByFile.get(targetFile.workspacePath) ?? [];
  const unknowns = [
    ...scanGoFileUnknowns(targetFile, fileImports),
    ...importFacts.unresolvedUnknowns.filter((item) => item.file === targetFile.workspacePath),
  ];

  return ok(
    buildGoRawSliceFacts({
      context,
      importsByFile: importFacts.importsByFile,
      file: targetFile,
      focusSymbolId,
      complexity: collectGoFileComplexity(targetFile),
      escapeHatches: collectGoEscapeHatches(targetFile),
      unknowns,
      relatedTestFiles: discoverGoRelatedTestsForFile(targetFile, context),
      knownCycles: input.knownCycles ?? [],
      maxConsumers: input.maxConsumers ?? 25,
      limitations: buildGoLimitations(context, explicitBuildConditions),
    }),
  );
}

function runFindReferences(
  context: GoProjectContext,
  cache: GoSessionCache,
  input: FindRawReferencesInput,
): Result<RawSymbolReferencesResult, LanguagePortError> {
  const parsed = parseSymbolId(input.symbolId);
  if (!parsed.ok) {
    return err(makeGoError("INVALID_INPUT", parsed.error.message));
  }
  const targetRecord = getAllSymbolRecords(context, cache).find(
    (item) => item.summary.symbolId === parsed.value.raw,
  );
  if (targetRecord === undefined) {
    return err(
      makeGoError("SYMBOL_NOT_FOUND", `Symbol '${input.symbolId}' was not found in Go project '${context.projectUnit.projectId}'.`),
    );
  }
  const targetFile = context.fileByPath.get(targetRecord.summary.file);
  if (targetFile === undefined) {
    return err(makeGoError("FILE_NOT_IN_PROJECT", `Source file '${targetRecord.summary.file}' is unavailable.`));
  }

  const importFacts = getImportFacts(context, cache);
  const references = findGoSymbolReferences(
    context,
    importFacts.importsByFile,
    targetFile,
    targetRecord,
    input.includeDeclaration ?? true,
  );
  return ok({ symbol: targetRecord.summary, references });
}

function createGoFactsSession(
  context: GoProjectContext,
  capturePublicApiFn: GoPublicApiCaptureFn,
  explicitBuildConditions?: GoBuildConditionsInput,
): LanguageAnalysisFactsSession {
  const cache: GoSessionCache = {
    importFacts: null,
    projectFacts: null,
    allSymbols: null,
    disposed: false,
  };

  return {
    languageId: GO_LANGUAGE_ID,
    projectId: context.projectUnit.projectId,
    extractProjectFacts: async () => ok(computeProjectFacts(context, cache, explicitBuildConditions)),
    extractSliceFacts: async (input) =>
      runExtractSliceFacts(context, cache, input, explicitBuildConditions),
    async listSymbols(input?: ListRawSymbolsInput): Promise<Result<readonly RawSymbolSummary[], LanguagePortError>> {
      const records = getAllSymbolRecords(context, cache);
      const filtered = records
        .map((item) => item.summary)
        .filter((sym) => {
          if (input?.file !== undefined && sym.file !== input.file) return false;
          if (input?.kind !== undefined && sym.kind !== input.kind) return false;
          return input?.exportedOnly !== true || sym.isExported;
        });
      return ok(filtered);
    },
    findReferences: async (input) => runFindReferences(context, cache, input),
    capturePublicApi: async (input) => capturePublicApiFn(context, input),
    async dispose(): Promise<void> {
      if (cache.disposed) return;
      cache.disposed = true;
      cache.importFacts = null;
      cache.projectFacts = null;
      cache.allSymbols = null;
      context.dispose();
    },
  };
}

export function createGoStaticAnalysisProvider(
  runtime: TreeSitterRuntime,
  options: GoStaticAnalysisOptions,
): StaticAnalysisProviderPort {
  const conditions = normalizeGoBuildConditions(options.buildConditions);
  return {
    languageId: GO_LANGUAGE_ID,
    executionTier: "tier0_static",
    factContextFingerprint: formatGoBuildSelectionFingerprint(conditions),
    async openSession(
      input: OpenLanguageSessionInput,
    ): Promise<Result<LanguageAnalysisFactsSession, LanguagePortError>> {
      const opened = await openGoProjectContext(
        runtime,
        input.workspaceRootAbs,
        input.projectUnit,
        options.buildConditions,
      );
      if (!opened.ok) return opened;
      return ok(createGoFactsSession(opened.value, options.capturePublicApi, options.buildConditions));
    },
  };
}
