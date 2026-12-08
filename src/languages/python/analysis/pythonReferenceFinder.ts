import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { parseSymbolId } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  FindRawReferencesInput,
  LanguagePortError,
  RawReferenceKind,
  RawSymbolReferenceLocation,
  RawSymbolReferencesResult,
} from "../../contracts/public.js";
import { PYTHON_LANGUAGE_ID } from "../runtime/pythonConfigParser.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import type { ParsedPythonImportRecord } from "./pythonImportFactExtractor.js";
import { extractFilePythonSymbols } from "./pythonSymbolExtractor.js";
import type { ExtractedPythonSymbol } from "./pythonSymbolExtractor.js";

const NON_CODE_ANCESTORS: ReadonlySet<string> = new Set([
  "string",
  "concatenated_string",
  "comment",
]);
const DEFINITION_PARENT_TYPES: ReadonlySet<string> = new Set([
  "function_definition",
  "class_definition",
  "assignment",
]);

function getLinePreview(sourceText: string, oneBasedLine: number): string {
  const lines = sourceText.split(/\r?\n/);
  return (lines[oneBasedLine - 1] ?? "").trim().slice(0, 120);
}

function isInsideNonCodeNode(node: SyntaxNode): boolean {
  let current: SyntaxNode | null = node.parent;
  while (current !== null) {
    if (NON_CODE_ANCESTORS.has(current.type)) return true;
    current = current.parent;
  }
  return false;
}

function isTargetDefinitionNode(
  file: ParsedPythonFile,
  node: SyntaxNode,
  target: ExtractedPythonSymbol,
): boolean {
  if (file.workspacePath !== target.summary.file) return false;
  const pos = toOneBasedPosition(node.startPosition);
  const parentType = node.parent?.type ?? "";
  return (
    pos.line === target.summary.position.line &&
    pos.column >= target.summary.position.column &&
    DEFINITION_PARENT_TYPES.has(parentType)
  );
}

function classifyReferenceKind(node: SyntaxNode): RawReferenceKind {
  const parentType = node.parent?.type ?? "";
  return parentType === "dotted_name" || parentType === "aliased_import" ? "import" : "value";
}

function collectIdentifierReferencesInFile(
  file: ParsedPythonFile,
  target: ExtractedPythonSymbol,
  includeDeclaration: boolean,
  out: RawSymbolReferenceLocation[],
): void {
  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (node.type !== "identifier" || node.text !== target.shortName) return true;
    if (isInsideNonCodeNode(node)) return false;

    const isDef = isTargetDefinitionNode(file, node, target);
    if (isDef && !includeDeclaration) return false;

    const pos = toOneBasedPosition(node.startPosition);
    out.push({
      file: file.workspacePath,
      position: pos,
      kind: classifyReferenceKind(node),
      isDefinition: isDef,
      preview: getLinePreview(file.sourceText, pos.line),
    });
    return false;
  });
}

export function findPythonSymbolReferences(
  context: PythonProjectContext,
  importRecords: readonly ParsedPythonImportRecord[],
  input: FindRawReferencesInput,
): Result<RawSymbolReferencesResult, LanguagePortError> {
  const parsed = parseSymbolId(input.symbolId);
  if (!parsed.ok) {
    return err({
      code: "INVALID_INPUT",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "INVALID_SYMBOL_ID",
      message: parsed.error.message,
    });
  }

  const definingFile = context.filesByPath.get(parsed.value.file);
  if (definingFile === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "SYMBOL_NOT_FOUND",
      message: `Symbol '${input.symbolId}' could not be found in Python project.`,
    });
  }

  const target = extractFilePythonSymbols(definingFile).find(
    (item) => item.summary.symbolId === parsed.value.raw,
  );
  if (target === undefined) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      languageId: PYTHON_LANGUAGE_ID,
      causeCode: "SYMBOL_NOT_FOUND",
      message: `Symbol '${input.symbolId}' could not be found in '${parsed.value.file}'.`,
    });
  }

  const includeDeclaration = input.includeDeclaration ?? true;
  const candidateFiles = new Set<WorkspacePath>([definingFile.workspacePath]);
  for (const rec of importRecords) {
    if (rec.targetFile === definingFile.workspacePath) {
      candidateFiles.add(rec.fromFile);
    }
  }

  const references: RawSymbolReferenceLocation[] = [];
  for (const filePath of [...candidateFiles].sort(compareWorkspacePaths)) {
    const file = context.filesByPath.get(filePath);
    if (file !== undefined) {
      collectIdentifierReferencesInFile(file, target, includeDeclaration, references);
    }
  }

  return ok({ symbol: target.summary, references });
}
