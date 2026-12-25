import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { formatSymbolId } from "../../../shared/symbolId.js";
import type { SymbolId, SymbolKind } from "../../../shared/symbolId.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringSourcePosition } from "../../contracts/public.js";
import { buildPythonModuleIndex } from "../runtime/pythonModuleResolver.js";
import type { PythonModuleIndex } from "../runtime/pythonModuleResolver.js";
import type { ParsedPythonFile, PythonProjectContext } from "../runtime/pythonProjectContext.js";
import { analyzePythonDunderAll, collectFilePythonImports } from "./pythonImportParser.js";
import type {
  PythonDunderAllEntry,
  PythonDunderAllInfo,
  PythonParsedImport,
} from "./pythonImportParser.js";
import { collectPatternTargetNames } from "./pythonLexicalScope.js";

export type { PythonDunderAllEntry, PythonDunderAllInfo, PythonParsedImport };

const UPPERCASE_CONSTANT_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const CONDITIONAL_STMT_TYPES: ReadonlySet<string> = new Set([
  "if_statement",
  "try_statement",
  "for_statement",
  "while_statement",
  "with_statement",
  "match_statement",
]);

export interface PythonTopLevelDecl {
  readonly symbolId: SymbolId;
  readonly kind: SymbolKind;
  readonly shortName: string;
  readonly qualifiedName: string;
  readonly file: WorkspacePath;
  readonly position: RefactoringSourcePosition;
  readonly nameNode: SyntaxNode;
  readonly statementNode: SyntaxNode;
  readonly isDecorated: boolean;
  readonly hasMetaclass: boolean;
  readonly isExported: boolean;
  readonly isDuplicate: boolean;
  readonly topLevel: boolean;
}

export interface PythonFileIndex {
  readonly file: ParsedPythonFile;
  readonly decls: readonly PythonTopLevelDecl[];
  readonly allTopLevelBindings: ReadonlySet<string>;
  readonly duplicateOrConditionalNames: ReadonlySet<string>;
  readonly dunderAll: PythonDunderAllInfo;
  readonly imports: readonly PythonParsedImport[];
}

export interface PythonTransformProjectIndex {
  readonly moduleIndex: PythonModuleIndex;
  readonly fileIndexByPath: ReadonlyMap<WorkspacePath, PythonFileIndex>;
}

function unwrapDecorated(node: SyntaxNode): { readonly inner: SyntaxNode; readonly isDecorated: boolean } {
  return node.type === "decorated_definition"
    ? { inner: node.childForFieldName("definition") ?? node, isDecorated: true }
    : { inner: node, isDecorated: false };
}

function classHasMetaclass(classNode: SyntaxNode): boolean {
  const superclasses = classNode.childForFieldName("superclasses");
  if (superclasses === null) return false;
  return superclasses.namedChildren.some(
    (child) => child?.type === "keyword_argument" && child.childForFieldName("name")?.text === "metaclass",
  );
}

function allocateSymbolId(
  file: WorkspacePath,
  kind: SymbolKind,
  name: string,
  seenCounts: Map<string, number>,
): { readonly symbolId: SymbolId | null; readonly count: number } {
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
  return { symbolId: formatted.ok ? formatted.value : null, count };
}

function collectClassMethods(
  file: ParsedPythonFile,
  classNode: SyntaxNode,
  ownerPath: string,
  seenCounts: Map<string, number>,
  out: PythonTopLevelDecl[],
): void {
  const body = classNode.childForFieldName("body");
  if (body === null) return;
  for (const rawChild of body.namedChildren) {
    if (rawChild === null) continue;
    const { inner, isDecorated } = unwrapDecorated(rawChild);
    if (inner.type === "function_definition") {
      const nameNode = inner.childForFieldName("name");
      if (nameNode === null) continue;
      const qualified = `${ownerPath}.${nameNode.text}`;
      const { symbolId, count } = allocateSymbolId(file.workspacePath, "method", qualified, seenCounts);
      if (symbolId === null) continue;
      out.push({
        symbolId,
        kind: "method",
        shortName: nameNode.text,
        qualifiedName: qualified,
        file: file.workspacePath,
        position: toOneBasedPosition(rawChild.startPosition),
        nameNode,
        statementNode: rawChild,
        isDecorated,
        hasMetaclass: false,
        isExported: !nameNode.text.startsWith("_"),
        isDuplicate: count > 1,
        topLevel: false,
      });
    } else if (inner.type === "class_definition") {
      const nestedName = inner.childForFieldName("name")?.text;
      if (nestedName !== undefined) {
        collectClassMethods(file, inner, `${ownerPath}.${nestedName}`, seenCounts, out);
      }
    }
  }
}

interface FileDeclAccumulator {
  readonly file: ParsedPythonFile;
  readonly isTopExported: (name: string) => boolean;
  readonly decls: PythonTopLevelDecl[];
  readonly seenCounts: Map<string, number>;
  readonly bindingCounts: Map<string, number>;
  readonly allTopLevelBindings: Set<string>;
  readonly conditionalNames: Set<string>;
}

function recordBindingCount(acc: FileDeclAccumulator, name: string): void {
  acc.allTopLevelBindings.add(name);
  acc.bindingCounts.set(name, (acc.bindingCounts.get(name) ?? 0) + 1);
}

function collectDefOrClass(
  acc: FileDeclAccumulator,
  rawChild: SyntaxNode,
  inner: SyntaxNode,
  isDecorated: boolean,
): void {
  const nameNode = inner.childForFieldName("name");
  if (nameNode === null) return;
  recordBindingCount(acc, nameNode.text);
  const kind: SymbolKind = inner.type === "function_definition" ? "function" : "class";
  const { symbolId, count } = allocateSymbolId(acc.file.workspacePath, kind, nameNode.text, acc.seenCounts);
  if (symbolId !== null) {
    acc.decls.push({
      symbolId,
      kind,
      shortName: nameNode.text,
      qualifiedName: nameNode.text,
      file: acc.file.workspacePath,
      position: toOneBasedPosition(rawChild.startPosition),
      nameNode,
      statementNode: rawChild,
      isDecorated,
      hasMetaclass: inner.type === "class_definition" && classHasMetaclass(inner),
      isExported: acc.isTopExported(nameNode.text),
      isDuplicate: count > 1,
      topLevel: true,
    });
  }
  if (inner.type === "class_definition") {
    collectClassMethods(acc.file, inner, nameNode.text, acc.seenCounts, acc.decls);
  }
}

function collectExpressionStmtDecl(acc: FileDeclAccumulator, stmtNode: SyntaxNode): void {
  const expr = stmtNode.firstNamedChild;
  if (expr?.type === "assignment") {
    const left = expr.childForFieldName("left");
    if (left?.type === "identifier" && left.text !== "__all__") {
      recordBindingCount(acc, left.text);
      const kind: SymbolKind = UPPERCASE_CONSTANT_PATTERN.test(left.text) ? "constant" : "variable";
      const { symbolId, count } = allocateSymbolId(acc.file.workspacePath, kind, left.text, acc.seenCounts);
      if (symbolId !== null) {
        acc.decls.push({
          symbolId,
          kind,
          shortName: left.text,
          qualifiedName: left.text,
          file: acc.file.workspacePath,
          position: toOneBasedPosition(stmtNode.startPosition),
          nameNode: left,
          statementNode: stmtNode,
          isDecorated: false,
          hasMetaclass: false,
          isExported: acc.isTopExported(left.text),
          isDuplicate: count > 1,
          topLevel: true,
        });
      }
      return;
    }
    const names = new Set<string>();
    collectPatternTargetNames(left, names);
    for (const name of names) recordBindingCount(acc, name);
    return;
  }
  if (expr?.type === "augmented_assignment") {
    const names = new Set<string>();
    collectPatternTargetNames(expr.childForFieldName("left"), names);
    for (const name of names) {
      acc.allTopLevelBindings.add(name);
      acc.conditionalNames.add(name);
    }
  }
}

function collectConditionalBlockBindings(acc: FileDeclAccumulator, blockNode: SyntaxNode): void {
  if (blockNode.type === "if_statement") {
    const cond = blockNode.childForFieldName("condition")?.text.trim() ?? "";
    if (cond === "TYPE_CHECKING" || cond.endsWith(".TYPE_CHECKING")) return;
  }
  walkSyntaxTree(blockNode, (node) => {
    if (node.type === "function_definition" || node.type === "class_definition") {
      const name = node.childForFieldName("name")?.text;
      if (name !== undefined) {
        acc.allTopLevelBindings.add(name);
        acc.conditionalNames.add(name);
      }
      return false;
    }
    if (node.type === "assignment" || node.type === "augmented_assignment") {
      const names = new Set<string>();
      collectPatternTargetNames(node.childForFieldName("left"), names);
      for (const name of names) {
        acc.allTopLevelBindings.add(name);
        acc.conditionalNames.add(name);
      }
    }
    return true;
  });
}

function buildFileIndex(file: ParsedPythonFile, moduleIndex: PythonModuleIndex): PythonFileIndex {
  const root = file.tree.rootNode;
  const dunderAll = analyzePythonDunderAll(root);
  const staticAllSet =
    dunderAll.kind === "static" ? new Set(dunderAll.entries.map((entry) => entry.value)) : null;
  const imports = collectFilePythonImports(file, moduleIndex);

  const acc: FileDeclAccumulator = {
    file,
    isTopExported: (name) => (staticAllSet !== null ? staticAllSet.has(name) : !name.startsWith("_")),
    decls: [],
    seenCounts: new Map<string, number>(),
    bindingCounts: new Map<string, number>(),
    allTopLevelBindings: new Set<string>(),
    conditionalNames: new Set<string>(),
  };

  for (const imp of imports) {
    if (imp.isTopLevel && imp.localName !== null) recordBindingCount(acc, imp.localName);
  }
  for (const rawChild of root.namedChildren) {
    if (rawChild === null) continue;
    const { inner, isDecorated } = unwrapDecorated(rawChild);
    if (inner.type === "function_definition" || inner.type === "class_definition") {
      collectDefOrClass(acc, rawChild, inner, isDecorated);
    } else if (inner.type === "expression_statement") {
      collectExpressionStmtDecl(acc, inner);
    } else if (CONDITIONAL_STMT_TYPES.has(inner.type)) {
      collectConditionalBlockBindings(acc, inner);
    }
  }

  const duplicateOrConditionalNames = new Set<string>(acc.conditionalNames);
  for (const [name, count] of acc.bindingCounts) {
    if (count > 1) duplicateOrConditionalNames.add(name);
  }
  return {
    file,
    decls: acc.decls,
    allTopLevelBindings: acc.allTopLevelBindings,
    duplicateOrConditionalNames,
    dunderAll,
    imports,
  };
}

export function buildPythonTransformProjectIndex(
  context: PythonProjectContext,
): PythonTransformProjectIndex {
  const moduleIndex = buildPythonModuleIndex(context);
  const fileIndexByPath = new Map<WorkspacePath, PythonFileIndex>();
  for (const file of context.files) {
    fileIndexByPath.set(file.workspacePath, buildFileIndex(file, moduleIndex));
  }
  return { moduleIndex, fileIndexByPath };
}
