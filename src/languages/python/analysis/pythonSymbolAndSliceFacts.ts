import { countLinesInRange, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareSymbolIds } from "../../../shared/symbolId.js";
import type { SymbolId } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  ExtractSliceFactsInput,
  LanguagePortError,
  RawSliceFacts,
  RawSliceInternalEdge,
  RawSliceSymbolNode,
  UnifiedResidualUnknown,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import {
  collectPythonEffectiveLineSet,
  computePythonFunctionComplexity,
  measurePythonFileComplexity,
  scanPythonFileEscapeHatches,
} from "./pythonComplexityAndEscapeHatches.js";
import type { ParsedPythonImportRecord } from "./pythonImportFactExtractor.js";
import { findPythonSymbolReferences } from "./pythonReferenceFinder.js";
import {
  buildPythonCycleSymbolEdges,
  buildPythonExternalConsumers,
  buildPythonProjectConfigSummary,
  resolvePythonFocusSymbolId,
} from "./pythonSliceConsumers.js";
import {
  extractFilePythonSymbols,
  listPythonRawSymbols,
} from "./pythonSymbolExtractor.js";
import type { ExtractedPythonSymbol } from "./pythonSymbolExtractor.js";

const MUTABLE_LITERAL_TYPES: ReadonlySet<string> = new Set([
  "dictionary",
  "list",
  "set",
  "dictionary_comprehension",
  "list_comprehension",
  "set_comprehension",
]);

const MUTABLE_CONSTRUCTOR_NAMES: ReadonlySet<string> = new Set([
  "dict",
  "list",
  "set",
  "defaultdict",
  "deque",
  "Counter",
  "OrderedDict",
  "bytearray",
]);

const SKIP_IDENTIFIER_ANCESTORS: ReadonlySet<string> = new Set([
  "string",
  "concatenated_string",
  "comment",
]);

const DEFAULT_MAX_CONSUMERS = 50;

export { findPythonSymbolReferences, listPythonRawSymbols };

function collectGlobalMutatedNames(root: SyntaxNode): ReadonlySet<string> {
  const names = new Set<string>();
  walkSyntaxTree(root, (node) => {
    if (node.type === "global_statement") {
      for (const child of node.namedChildren) {
        if (child?.type === "identifier") names.add(child.text);
      }
      return false;
    }
    return true;
  });
  return names;
}

function inspectTopLevelAssignmentTraits(
  node: SyntaxNode,
  name: string,
  globalMutatedNames: ReadonlySet<string>,
): { readonly hasMutableModuleState: boolean; readonly hasTopLevelSideEffect: boolean } {
  const assign = node.type === "expression_statement" ? node.firstNamedChild : null;
  if (assign?.type !== "assignment") {
    return { hasMutableModuleState: false, hasTopLevelSideEffect: false };
  }
  const right = assign.childForFieldName("right");
  if (right === null) {
    return { hasMutableModuleState: globalMutatedNames.has(name), hasTopLevelSideEffect: false };
  }

  let hasMutable = globalMutatedNames.has(name) || MUTABLE_LITERAL_TYPES.has(right.type);
  let hasSideEffect = false;

  if (right.type === "call") {
    const fnText = right.childForFieldName("function")?.text ?? "";
    const shortFn = fnText.split(".").pop() ?? fnText;
    if (MUTABLE_CONSTRUCTOR_NAMES.has(shortFn)) {
      hasMutable = true;
    } else {
      hasSideEffect = true;
    }
  } else {
    walkSyntaxTree(right, (child) => {
      if (child.type === "call") {
        hasSideEffect = true;
        return false;
      }
      return true;
    });
  }

  return { hasMutableModuleState: hasMutable, hasTopLevelSideEffect: hasSideEffect };
}

function measureSymbolMaxComplexity(node: SyntaxNode): number {
  let maxComplexity = 1;
  walkSyntaxTree(node, (child) => {
    if (child.type === "function_definition") {
      maxComplexity = Math.max(maxComplexity, computePythonFunctionComplexity(child));
    }
    return true;
  });
  return maxComplexity;
}

function buildSliceSymbolNodes(
  file: ParsedPythonFile,
  topLevelSymbols: readonly ExtractedPythonSymbol[],
): readonly RawSliceSymbolNode[] {
  const effectiveLineSet = collectPythonEffectiveLineSet(file.tree.rootNode);
  const globalMutatedNames = collectGlobalMutatedNames(file.tree.rootNode);

  return topLevelSymbols.map((item) => {
    const startLine = item.node.startPosition.row + 1;
    const endLine = item.node.endPosition.row + 1;
    const effectiveLines = Math.max(1, countLinesInRange(effectiveLineSet, startLine, endLine));
    const traits =
      item.summary.kind === "constant" || item.summary.kind === "variable"
        ? inspectTopLevelAssignmentTraits(item.node, item.shortName, globalMutatedNames)
        : { hasMutableModuleState: false, hasTopLevelSideEffect: false };

    return {
      symbolId: item.summary.symbolId,
      name: item.summary.name,
      ...(item.summary.ownerName !== undefined ? { ownerName: item.summary.ownerName } : {}),
      kind: item.summary.kind,
      isExported: item.summary.isExported,
      isDefaultExport: item.summary.isDefaultExport,
      position: item.summary.position,
      effectiveLines,
      maxComplexity: measureSymbolMaxComplexity(item.node),
      hasMutableModuleState: traits.hasMutableModuleState,
      hasTopLevelSideEffect: traits.hasTopLevelSideEffect,
    };
  });
}

function isNonCodeNode(node: SyntaxNode): boolean {
  let cur: SyntaxNode | null = node.parent;
  while (cur !== null) {
    if (SKIP_IDENTIFIER_ANCESTORS.has(cur.type)) return true;
    cur = cur.parent;
  }
  return false;
}

function buildInternalSymbolEdges(
  topLevelSymbols: readonly ExtractedPythonSymbol[],
): readonly RawSliceInternalEdge[] {
  const symbolByName = new Map<string, SymbolId>();
  for (const sym of topLevelSymbols) {
    if (!symbolByName.has(sym.shortName)) symbolByName.set(sym.shortName, sym.summary.symbolId);
  }

  const edgeMap = new Map<string, RawSliceInternalEdge>();
  for (const sym of topLevelSymbols) {
    walkSyntaxTree(sym.node, (node) => {
      if (node.type !== "identifier") return true;
      if (isNonCodeNode(node)) return false;
      if (node.parent?.type === "attribute" && node.parent.childForFieldName("attribute")?.id === node.id) {
        return false;
      }
      const targetId = symbolByName.get(node.text);
      if (targetId === undefined || targetId === sym.summary.symbolId) return false;
      const key = `${sym.summary.symbolId}->${targetId}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, { fromSymbolId: sym.summary.symbolId, toSymbolId: targetId, kind: "value" });
      }
      return false;
    });
  }

  return [...edgeMap.values()].sort((left, right) => {
    const byFrom = compareSymbolIds(left.fromSymbolId, right.fromSymbolId);
    return byFrom !== 0 ? byFrom : compareSymbolIds(left.toSymbolId, right.toSymbolId);
  });
}

export interface ExtractPythonSliceFactsParams {
  readonly context: PythonProjectContext;
  readonly input: ExtractSliceFactsInput;
  readonly importRecords: readonly ParsedPythonImportRecord[];
  readonly unknowns: readonly UnifiedResidualUnknown[];
  readonly relatedTestsByFile: Readonly<Record<string, readonly WorkspacePath[]>>;
  readonly limitations: readonly string[];
}

export function extractPythonSliceFacts(
  params: ExtractPythonSliceFactsParams,
): Result<RawSliceFacts, LanguagePortError> {
  const targetFile = params.context.filesByPath.get(params.input.file);
  if (targetFile === undefined) {
    return err({
      code: "FILE_NOT_IN_PROJECT",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "FILE_NOT_IN_PROJECT",
      message: `File '${params.input.file}' is not part of Python project '${params.context.projectUnit.projectId}'.`,
    });
  }

  const allSymbols = extractFilePythonSymbols(targetFile);
  const focusResult = resolvePythonFocusSymbolId(params.input.file, params.input.symbolId, allSymbols);
  if (!focusResult.ok) return focusResult;

  const topLevelSymbols = allSymbols.filter((item) => item.topLevel);
  return ok({
    file: targetFile.workspacePath,
    focusSymbolId: focusResult.value,
    complexity: measurePythonFileComplexity(targetFile),
    escapeHatches: scanPythonFileEscapeHatches(targetFile),
    symbols: buildSliceSymbolNodes(targetFile, topLevelSymbols),
    internalEdges: buildInternalSymbolEdges(topLevelSymbols),
    cycleSymbolEdges: buildPythonCycleSymbolEdges(
      params.input.knownCycles ?? [],
      params.importRecords,
    ),
    externalConsumers: buildPythonExternalConsumers(
      targetFile.workspacePath,
      params.importRecords,
      params.input.maxConsumers ?? DEFAULT_MAX_CONSUMERS,
    ),
    projectConfigSummary: buildPythonProjectConfigSummary(params.context),
    relatedTestFiles: params.relatedTestsByFile[targetFile.workspacePath] ?? [],
    unknowns: params.unknowns.filter((item) => item.file === targetFile.workspacePath),
    limitations: params.limitations,
  });
}
