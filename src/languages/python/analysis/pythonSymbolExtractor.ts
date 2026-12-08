import { toOneBasedPosition } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { compareSymbolIds, formatSymbolId } from "../../../shared/symbolId.js";
import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ListRawSymbolsInput, RawSymbolSummary } from "../../contracts/public.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";

export interface ExtractedPythonSymbol {
  readonly summary: RawSymbolSummary;
  readonly node: SyntaxNode;
  readonly shortName: string;
  readonly topLevel: boolean;
}

const UPPERCASE_CONSTANT_PATTERN = /^[A-Z][A-Z0-9_]*$/;

function unwrapDecorated(node: SyntaxNode): SyntaxNode {
  return node.type === "decorated_definition"
    ? (node.childForFieldName("definition") ?? node)
    : node;
}

function extractStaticDunderAll(root: SyntaxNode): ReadonlySet<string> | null {
  for (const child of root.namedChildren) {
    if (child?.type !== "expression_statement") continue;
    const assign = child.firstNamedChild;
    if (assign?.type !== "assignment") continue;
    if (assign.childForFieldName("left")?.text !== "__all__") continue;
    const right = assign.childForFieldName("right");
    if (right === null || (right.type !== "list" && right.type !== "tuple")) return null;

    const names = new Set<string>();
    for (const item of right.namedChildren) {
      if (item?.type === "string") {
        const stripped = item.text.replace(/^[rRuUbBfF]*(['"]{1,3})|(['"]{1,3})$/g, "");
        if (stripped.length > 0) names.add(stripped);
      }
    }
    return names;
  }
  return null;
}

function allocateSymbolId(
  file: WorkspacePath,
  kind: SymbolKind,
  name: string,
  seenCounts: Map<string, number>,
): SymbolId | null {
  const key = `${kind}|${name}`;
  const count = (seenCounts.get(key) ?? 0) + 1;
  seenCounts.set(key, count);
  const disambiguator = count > 1 ? `#${String(count)}` : undefined;
  const formatted = formatSymbolId({
    file,
    kind,
    name,
    ...(disambiguator !== undefined ? { disambiguator } : {}),
  });
  return formatted.ok ? formatted.value : null;
}

function collectClassMethods(
  file: ParsedPythonFile,
  classNode: SyntaxNode,
  ownerPath: string,
  seenCounts: Map<string, number>,
  out: ExtractedPythonSymbol[],
): void {
  const body = classNode.childForFieldName("body");
  if (body === null) return;

  for (const rawChild of body.namedChildren) {
    if (rawChild === null) continue;
    const child = unwrapDecorated(rawChild);
    if (child.type === "function_definition") {
      const nameNode = child.childForFieldName("name");
      if (nameNode === null) continue;
      const qualified = `${ownerPath}.${nameNode.text}`;
      const symbolId = allocateSymbolId(file.workspacePath, "method", qualified, seenCounts);
      if (symbolId === null) continue;
      out.push({
        summary: {
          symbolId,
          name: qualified,
          ownerName: ownerPath,
          kind: "method",
          file: file.workspacePath,
          isExported: !nameNode.text.startsWith("_"),
          isDefaultExport: false,
          position: toOneBasedPosition(rawChild.startPosition),
        },
        node: rawChild,
        shortName: nameNode.text,
        topLevel: false,
      });
    } else if (child.type === "class_definition") {
      const nestedName = child.childForFieldName("name")?.text;
      if (nestedName !== undefined) {
        collectClassMethods(file, child, `${ownerPath}.${nestedName}`, seenCounts, out);
      }
    }
  }
}

function collectTopLevelAssignmentSymbol(
  file: ParsedPythonFile,
  stmtNode: SyntaxNode,
  isTopLevelExported: (name: string) => boolean,
  seenCounts: Map<string, number>,
  out: ExtractedPythonSymbol[],
): void {
  const assign = stmtNode.firstNamedChild;
  if (assign?.type !== "assignment") return;
  const left = assign.childForFieldName("left");
  if (left?.type !== "identifier" || left.text === "__all__") return;

  const kind: SymbolKind = UPPERCASE_CONSTANT_PATTERN.test(left.text) ? "constant" : "variable";
  const symbolId = allocateSymbolId(file.workspacePath, kind, left.text, seenCounts);
  if (symbolId === null) return;
  out.push({
    summary: {
      symbolId,
      name: left.text,
      kind,
      file: file.workspacePath,
      isExported: isTopLevelExported(left.text),
      isDefaultExport: false,
      position: toOneBasedPosition(stmtNode.startPosition),
    },
    node: stmtNode,
    shortName: left.text,
    topLevel: true,
  });
}

function collectTopLevelDefSymbol(
  file: ParsedPythonFile,
  rawChild: SyntaxNode,
  child: SyntaxNode,
  isTopLevelExported: (name: string) => boolean,
  seenCounts: Map<string, number>,
  out: ExtractedPythonSymbol[],
): void {
  const nameNode = child.childForFieldName("name");
  if (nameNode === null) return;
  const kind: SymbolKind = child.type === "function_definition" ? "function" : "class";
  const symbolId = allocateSymbolId(file.workspacePath, kind, nameNode.text, seenCounts);
  if (symbolId === null) return;

  out.push({
    summary: {
      symbolId,
      name: nameNode.text,
      kind,
      file: file.workspacePath,
      isExported: isTopLevelExported(nameNode.text),
      isDefaultExport: false,
      position: toOneBasedPosition(rawChild.startPosition),
    },
    node: rawChild,
    shortName: nameNode.text,
    topLevel: true,
  });
  if (child.type === "class_definition") {
    collectClassMethods(file, child, nameNode.text, seenCounts, out);
  }
}

export function extractFilePythonSymbols(file: ParsedPythonFile): readonly ExtractedPythonSymbol[] {
  const root = file.tree.rootNode;
  const dunderAll = extractStaticDunderAll(root);
  const seenCounts = new Map<string, number>();
  const out: ExtractedPythonSymbol[] = [];

  const isTopLevelExported = (name: string): boolean =>
    dunderAll !== null ? dunderAll.has(name) : !name.startsWith("_");

  for (const rawChild of root.namedChildren) {
    if (rawChild === null) continue;
    const child = unwrapDecorated(rawChild);
    if (child.type === "function_definition" || child.type === "class_definition") {
      collectTopLevelDefSymbol(file, rawChild, child, isTopLevelExported, seenCounts, out);
    } else if (child.type === "expression_statement") {
      collectTopLevelAssignmentSymbol(file, child, isTopLevelExported, seenCounts, out);
    }
  }
  return out;
}

export function listPythonRawSymbols(
  context: PythonProjectContext,
  input: ListRawSymbolsInput = {},
): readonly RawSymbolSummary[] {
  const summaries: RawSymbolSummary[] = [];
  for (const file of context.files) {
    if (input.file !== undefined && file.workspacePath !== input.file) continue;
    for (const extracted of extractFilePythonSymbols(file)) {
      if (input.kind !== undefined && extracted.summary.kind !== input.kind) continue;
      if (input.exportedOnly === true && !extracted.summary.isExported) continue;
      summaries.push(extracted.summary);
    }
  }
  return summaries.sort((left, right) => {
    const byFile = compareWorkspacePaths(left.file, right.file);
    if (byFile !== 0) return byFile;
    if (left.position.line !== right.position.line) return left.position.line - right.position.line;
    return compareSymbolIds(left.symbolId, right.symbolId);
  });
}
