import type {
  GraphView,
  LanguageAnalysisFactsSession,
  LanguagePortError,
  ProjectUnitDescriptor,
  RawKnownCycleRef,
  RawProjectAnalysisFacts,
  StaticAnalysisProviderPort,
} from "../../languages/contracts/public.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { ArchitectureFitnessSnapshot } from "./domain/fitnessTypes.js";
import { projectDependencyGraphView } from "./domain/graphViews.js";
import { DEFAULT_SYMBOL_LIST_LIMIT, MAX_SYMBOL_LIST_LIMIT } from "./domain/inspectionTypes.js";
import type {
  CapturePublicApiInput,
  FindReferencesInput,
  ListSymbolsInput,
  PublicApiSnapshot,
  SymbolListReport,
  SymbolReferencesReport,
  TypeDiagnosticsReport,
} from "./domain/inspectionTypes.js";
import { assembleRefactorSliceReport } from "./domain/refactorSliceAssembler.js";
import {
  DEFAULT_SLICE_MAX_CONSUMERS,
  MAX_SLICE_MAX_CONSUMERS,
} from "./domain/refactorSliceTypes.js";
import type {
  ExtractRefactorSliceInput,
  RefactorSliceReport,
} from "./domain/refactorSliceTypes.js";
import type { DependencyGraphReport, UnknownScanReport } from "./domain/types.js";
import { buildUnknownScanReport } from "./domain/unknowns.js";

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
  | "INVALID_SLICE_LIMIT"
  | "ANALYSIS_FAILED"
  | "BUILTIN_TYPECHECK_UNSUPPORTED"
  | "BUILD_CONTEXT_UNRESOLVED"
  | "PUBLIC_API_SCOPE_CONFLICT"
  | "PUBLIC_API_SCOPE_INDETERMINATE"
  | "PUBLIC_API_SCOPE_ENTRY_REMOVED"
  | "PUBLIC_API_SCOPE_UNSUPPORTED"
  | "PUBLIC_API_APPLICATION_MODE"
  | "GRAPH_VIEW_UNAVAILABLE"
  | "CAPABILITY_UNSUPPORTED";

export interface AnalysisError {
  readonly code: AnalysisErrorCode;
  readonly message: string;
}

export interface OpenAnalysisSessionInput {
  readonly workspaceRootAbs: string;
  readonly projectUnit: ProjectUnitDescriptor;
  readonly provider: StaticAnalysisProviderPort;
  readonly readonlyDependencyLookupRoots?: readonly string[];
}

export interface AnalysisSession {
  readonly supportsBuiltinTypeDiagnostics: boolean;
  analyzeDependencyGraph(view?: GraphView): Promise<Result<DependencyGraphReport, AnalysisError>>;
  extractRawFacts?(): Promise<Result<RawProjectAnalysisFacts, AnalysisError>>;
  scanUnknowns(): Promise<Result<UnknownScanReport, AnalysisError>>;
  listSymbols(input?: ListSymbolsInput): Promise<Result<SymbolListReport, AnalysisError>>;
  findReferences(input: FindReferencesInput): Promise<Result<SymbolReferencesReport, AnalysisError>>;
  capturePublicApi(input?: CapturePublicApiInput): Promise<Result<PublicApiSnapshot, AnalysisError>>;
  collectTypeDiagnostics(): Promise<Result<TypeDiagnosticsReport, AnalysisError>>;
  captureArchitectureFitness(
    precomputedGraph?: DependencyGraphReport,
  ): Promise<Result<ArchitectureFitnessSnapshot, AnalysisError>>;
  discoverRelatedTests(): Promise<
    Result<Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>, AnalysisError>
  >;
  extractRefactorSlice(
    input: ExtractRefactorSliceInput,
  ): Promise<Result<RefactorSliceReport, AnalysisError>>;
  dispose(): Promise<void>;
}

const KNOWN_ANALYSIS_ERROR_CODES = new Set<string>([
  "WORKSPACE_ROOT_NOT_FOUND",
  "WORKSPACE_ROOT_NOT_DIRECTORY",
  "PATH_OUTSIDE_WORKSPACE",
  "SYMLINK_ESCAPE",
  "TSCONFIG_NOT_FOUND",
  "TSCONFIG_INVALID",
  "TS_PROJECT_INIT_FAILED",
  "INVALID_SYMBOL_ID",
  "SYMBOL_NOT_FOUND",
  "INVALID_PAGINATION",
  "PUBLIC_API_ENTRY_NOT_FOUND",
  "FILE_NOT_IN_PROJECT",
  "INVALID_SLICE_LIMIT",
  "ANALYSIS_FAILED",
  "BUILTIN_TYPECHECK_UNSUPPORTED",
  "BUILD_CONTEXT_UNRESOLVED",
  "PUBLIC_API_SCOPE_CONFLICT",
  "PUBLIC_API_SCOPE_INDETERMINATE",
  "PUBLIC_API_SCOPE_ENTRY_REMOVED",
  "PUBLIC_API_SCOPE_UNSUPPORTED",
  "PUBLIC_API_APPLICATION_MODE",
  "GRAPH_VIEW_UNAVAILABLE",
  "CAPABILITY_UNSUPPORTED",
]);

function mapLanguagePortError(error: LanguagePortError): AnalysisError {
  if (error.causeCode !== undefined && KNOWN_ANALYSIS_ERROR_CODES.has(error.causeCode)) {
    return { code: error.causeCode as AnalysisErrorCode, message: error.message };
  }
  switch (error.code) {
    case "CAPABILITY_UNSUPPORTED":
      return { code: "CAPABILITY_UNSUPPORTED", message: error.message };
    case "FILE_NOT_IN_PROJECT":
      return { code: "FILE_NOT_IN_PROJECT", message: error.message };
    case "SYMBOL_NOT_FOUND":
      return { code: "SYMBOL_NOT_FOUND", message: error.message };
    case "INVALID_INPUT":
      return { code: "INVALID_SYMBOL_ID", message: error.message };
    default:
      return { code: "ANALYSIS_FAILED", message: error.message };
  }
}

function validatePagination(
  offsetInput: number | undefined,
  limitInput: number | undefined,
): Result<{ readonly offset: number; readonly limit: number }, AnalysisError> {
  const offset = offsetInput ?? 0;
  const limit = limitInput ?? DEFAULT_SYMBOL_LIST_LIMIT;
  if (!Number.isInteger(offset) || offset < 0) {
    return err({ code: "INVALID_PAGINATION", message: "Pagination offset must be a non-negative integer." });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SYMBOL_LIST_LIMIT) {
    return err({
      code: "INVALID_PAGINATION",
      message: `Pagination limit must be an integer between 1 and ${MAX_SYMBOL_LIST_LIMIT}.`,
    });
  }
  return ok({ offset, limit });
}

interface SessionState {
  disposed: boolean;
  cachedFacts: RawProjectAnalysisFacts | null;
  cachedGraph: DependencyGraphReport | null;
}

function ensureSessionOpen(state: SessionState): void {
  if (state.disposed) {
    throw new Error("Analysis session has already been disposed.");
  }
}

async function loadFacts(
  rawSession: LanguageAnalysisFactsSession,
  state: SessionState,
): Promise<Result<RawProjectAnalysisFacts, AnalysisError>> {
  ensureSessionOpen(state);
  if (state.cachedFacts !== null) return ok(state.cachedFacts);
  const extracted = await rawSession.extractProjectFacts();
  if (!extracted.ok) return err(mapLanguagePortError(extracted.error));
  state.cachedFacts = extracted.value;
  return ok(state.cachedFacts);
}

async function loadGraph(
  rawSession: LanguageAnalysisFactsSession,
  state: SessionState,
  view?: GraphView,
): Promise<Result<DependencyGraphReport, AnalysisError>> {
  ensureSessionOpen(state);
  if (view === undefined && state.cachedGraph !== null) return ok(state.cachedGraph);
  const factsResult = await loadFacts(rawSession, state);
  if (!factsResult.ok) return factsResult;
  const projected = projectDependencyGraphView(factsResult.value, view);
  if (!projected.ok) {
    return err({ code: projected.error.code, message: projected.error.message });
  }
  if (view === undefined) {
    state.cachedGraph = projected.value;
  }
  return ok(projected.value);
}

async function runListSymbols(
  rawSession: LanguageAnalysisFactsSession,
  state: SessionState,
  input: ListSymbolsInput = {},
): Promise<Result<SymbolListReport, AnalysisError>> {
  ensureSessionOpen(state);
  const pagination = validatePagination(input.offset, input.limit);
  if (!pagination.ok) return pagination;
  const listed = await rawSession.listSymbols({
    ...(input.file !== undefined ? { file: input.file } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.exportedOnly !== undefined ? { exportedOnly: input.exportedOnly } : {}),
  });
  if (!listed.ok) return err(mapLanguagePortError(listed.error));
  const { offset, limit } = pagination.value;
  const page = listed.value.slice(offset, offset + limit);
  return ok({
    total: listed.value.length,
    offset,
    limit,
    hasMore: offset + page.length < listed.value.length,
    items: page,
  });
}

async function runExtractSlice(
  rawSession: LanguageAnalysisFactsSession,
  state: SessionState,
  input: ExtractRefactorSliceInput,
): Promise<Result<RefactorSliceReport, AnalysisError>> {
  const maxConsumers = input.maxConsumers ?? DEFAULT_SLICE_MAX_CONSUMERS;
  if (!Number.isInteger(maxConsumers) || maxConsumers < 1 || maxConsumers > MAX_SLICE_MAX_CONSUMERS) {
    return err({
      code: "INVALID_SLICE_LIMIT",
      message: `maxConsumers must be an integer between 1 and ${MAX_SLICE_MAX_CONSUMERS}.`,
    });
  }
  const graphResult = await loadGraph(rawSession, state);
  if (!graphResult.ok) return graphResult;
  const knownCycles: readonly RawKnownCycleRef[] = graphResult.value.cycles
    .filter((cycle) => cycle.files.includes(input.file))
    .map((cycle) => ({ id: cycle.id, files: cycle.files }));

  const sliced = await rawSession.extractSliceFacts({
    file: input.file,
    ...(input.symbolId !== undefined ? { symbolId: input.symbolId } : {}),
    maxConsumers,
    knownCycles,
  });
  if (!sliced.ok) return err(mapLanguagePortError(sliced.error));
  return ok(assembleRefactorSliceReport(sliced.value, knownCycles));
}

function buildArchitectureFitnessSnapshot(
  facts: RawProjectAnalysisFacts,
  graph: DependencyGraphReport,
): ArchitectureFitnessSnapshot {
  return {
    cycleCount: graph.cycles.length,
    cycles: graph.cycles,
    escapeHatches: facts.escapeHatches,
    fileComplexity: facts.fileComplexity,
    dependencyEdges: graph.edges.map((edge) => ({ from: edge.from, to: edge.to })),
    blockingUnknowns: facts.unknowns
      .filter((item) => item.severity === "blocking")
      .map((item) => ({
        id: item.id,
        category: item.category,
        rawCategory: item.rawCategory ?? item.category,
        file: item.file,
        position: item.position,
        reason: item.reason,
      })),
  };
}

export function createAnalysisSession(rawSession: LanguageAnalysisFactsSession): AnalysisSession {
  const state: SessionState = { disposed: false, cachedFacts: null, cachedGraph: null };

  return {
    supportsBuiltinTypeDiagnostics: rawSession.collectBuiltinTypeDiagnostics !== undefined,
    analyzeDependencyGraph: (view) => loadGraph(rawSession, state, view),
    extractRawFacts: () => loadFacts(rawSession, state),
    async scanUnknowns() {
      const facts = await loadFacts(rawSession, state);
      return facts.ok
        ? ok(buildUnknownScanReport(facts.value.unknowns, facts.value.limitations))
        : facts;
    },
    listSymbols: (input) => runListSymbols(rawSession, state, input),
    async findReferences(input) {
      ensureSessionOpen(state);
      const found = await rawSession.findReferences(input);
      if (!found.ok) return err(mapLanguagePortError(found.error));
      return ok({
        symbol: found.value.symbol,
        total: found.value.references.length,
        references: found.value.references,
      });
    },
    async capturePublicApi(input) {
      ensureSessionOpen(state);
      const captured = await rawSession.capturePublicApi(input);
      return captured.ok ? ok(captured.value) : err(mapLanguagePortError(captured.error));
    },
    async collectTypeDiagnostics() {
      ensureSessionOpen(state);
      if (rawSession.collectBuiltinTypeDiagnostics === undefined) {
        return err({
          code: "BUILTIN_TYPECHECK_UNSUPPORTED",
          message: `Language '${rawSession.languageId}' does not provide builtin session type diagnostics.`,
        });
      }
      const collected = await rawSession.collectBuiltinTypeDiagnostics();
      return collected.ok ? ok(collected.value) : err(mapLanguagePortError(collected.error));
    },
    async captureArchitectureFitness(precomputedGraph) {
      const facts = await loadFacts(rawSession, state);
      if (!facts.ok) return facts;
      const graph = precomputedGraph !== undefined ? ok(precomputedGraph) : await loadGraph(rawSession, state);
      if (!graph.ok) return graph;
      return ok(buildArchitectureFitnessSnapshot(facts.value, graph.value));
    },
    async discoverRelatedTests() {
      const facts = await loadFacts(rawSession, state);
      return facts.ok
        ? ok(facts.value.relatedTestsByFile as Readonly<Record<WorkspacePath, readonly WorkspacePath[]>>)
        : facts;
    },
    extractRefactorSlice: (input) => runExtractSlice(rawSession, state, input),
    async dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.cachedFacts = null;
      state.cachedGraph = null;
      await rawSession.dispose();
    },
  };
}

export async function openAnalysisSession(
  input: OpenAnalysisSessionInput,
): Promise<Result<AnalysisSession, AnalysisError>> {
  const opened = await input.provider.openSession({
    workspaceRootAbs: input.workspaceRootAbs,
    projectUnit: input.projectUnit,
    ...(input.readonlyDependencyLookupRoots !== undefined
      ? { readonlyDependencyLookupRoots: input.readonlyDependencyLookupRoots }
      : {}),
  });
  return opened.ok ? ok(createAnalysisSession(opened.value)) : err(mapLanguagePortError(opened.error));
}
