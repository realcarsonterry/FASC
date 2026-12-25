import { toOneBasedPosition } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type {
  PlannedRenameEdit,
  RefactoringError,
  RenameEditKind,
} from "../../contracts/public.js";
import {
  analyzePythonFunctionScope,
  collectComprehensionLocals,
  collectParameterNames,
  collectPatternTargetNames,
} from "./pythonLexicalScope.js";
import type { PythonLexicalScopeStack } from "./pythonLexicalScope.js";
import type { PythonFileIndex, PythonTopLevelDecl } from "./pythonModuleIndex.js";

const SKIP_NODE_TYPES: ReadonlySet<string> = new Set([
  "string",
  "comment",
  "import_statement",
  "import_from_statement",
  "nonlocal_statement",
]);

const COMPREHENSION_NODE_TYPES: ReadonlySet<string> = new Set([
  "list_comprehension",
  "dictionary_comprehension",
  "set_comprehension",
  "generator_expression",
]);

export interface PythonBinderState {
  readonly fileIndex: PythonFileIndex;
  readonly target: PythonTopLevelDecl;
  readonly newName: string;
  readonly hasUnaliasedBinding: boolean;
  readonly modulePaths: readonly (readonly string[])[];
  readonly scope: PythonLexicalScopeStack;
  readonly edits: PlannedRenameEdit[];
  readonly seenOffsets: Set<number>;
  error: RefactoringError | null;
}

function toLfOffset(content: string, rawOffset: number): number {
  if (!content.includes("\r\n")) return rawOffset;
  let crCount = 0;
  for (let i = 0; i < rawOffset && i < content.length; i += 1) {
    if (content[i] === "\r" && content[i + 1] === "\n") crCount += 1;
  }
  return rawOffset - crCount;
}

export function recordPythonEditSpan(
  state: PythonBinderState,
  startIndex: number,
  endIndex: number,
  line: number,
  column: number,
  kind: RenameEditKind,
): void {
  if (state.error !== null || state.seenOffsets.has(startIndex)) return;
  const content = state.fileIndex.file.sourceText;
  const rawSlice = content.slice(startIndex, endIndex);
  if (rawSlice !== state.target.shortName) {
    state.error = {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `AST span mismatch in '${state.fileIndex.file.workspacePath}' (expected '${state.target.shortName}', found '${rawSlice}').`,
      evidence: { symbolId: state.target.symbolId, file: state.fileIndex.file.workspacePath },
    };
    return;
  }
  state.seenOffsets.add(startIndex);
  state.edits.push({
    file: state.fileIndex.file.workspacePath,
    start: toLfOffset(content, startIndex),
    end: toLfOffset(content, endIndex),
    line,
    column,
    oldText: state.target.shortName,
    replacementText: state.newName,
    kind,
  });
}

export function recordPythonNodeEdit(
  state: PythonBinderState,
  node: SyntaxNode,
  kind: RenameEditKind,
): void {
  const pos = toOneBasedPosition(node.startPosition);
  recordPythonEditSpan(state, node.startIndex, node.endIndex, pos.line, pos.column, kind);
}

function extractDottedChain(node: SyntaxNode): readonly string[] | null {
  if (node.type === "identifier") return [node.text];
  if (node.type === "attribute") {
    const obj = node.childForFieldName("object");
    const attr = node.childForFieldName("attribute");
    if (obj === null || attr === null) return null;
    const prefix = extractDottedChain(obj);
    return prefix !== null ? [...prefix, attr.text] : null;
  }
  return null;
}

function matchesExposedModulePath(
  chain: readonly string[],
  modulePaths: readonly (readonly string[])[],
): boolean {
  return modulePaths.some(
    (pathSegs) => pathSegs.length === chain.length && pathSegs.every((seg, i) => seg === chain[i]),
  );
}

function isObjectOfEnclosingAttribute(node: SyntaxNode): boolean {
  return node.parent?.type === "attribute" && node.parent.childForFieldName("object")?.id === node.id;
}

function visitFunctionNode(node: SyntaxNode, state: PythonBinderState): void {
  const params = node.childForFieldName("parameters");
  if (params !== null) {
    for (const p of params.namedChildren) {
      if (p === null) continue;
      if (p.type === "default_parameter" || p.type === "typed_default_parameter") {
        visitPythonExprNode(p.childForFieldName("type"), state);
        visitPythonExprNode(p.childForFieldName("value"), state);
      } else if (p.type === "typed_parameter") {
        visitPythonExprNode(p.childForFieldName("type"), state);
      }
    }
  }
  visitPythonExprNode(node.childForFieldName("return_type"), state);
  if (state.error !== null) return;

  const info = analyzePythonFunctionScope(node);
  state.scope.push({ kind: "function", locals: info.locals, globals: info.globals });
  try {
    visitPythonExprNode(node.childForFieldName("body"), state);
  } finally {
    state.scope.pop();
  }
}

function visitLambdaNode(node: SyntaxNode, state: PythonBinderState): void {
  const params = node.childForFieldName("parameters");
  const locals = new Set<string>();
  collectParameterNames(params, locals);
  if (params !== null) {
    for (const p of params.namedChildren) {
      if (p?.type === "default_parameter") visitPythonExprNode(p.childForFieldName("value"), state);
    }
  }
  if (state.error !== null) return;
  state.scope.push({ kind: "function", locals, globals: new Set() });
  try {
    visitPythonExprNode(node.childForFieldName("body"), state);
  } finally {
    state.scope.pop();
  }
}

function recordClassBodyChildBinding(child: SyntaxNode, classLocals: Set<string>): void {
  const inner =
    child.type === "decorated_definition"
      ? (child.childForFieldName("definition") ?? child)
      : child;
  if (inner.type === "function_definition" || inner.type === "class_definition") {
    const name = inner.childForFieldName("name")?.text;
    if (name !== undefined) classLocals.add(name);
    return;
  }
  if (inner.type === "expression_statement") {
    const expr = inner.firstNamedChild;
    if (expr?.type === "assignment" || expr?.type === "augmented_assignment") {
      collectPatternTargetNames(expr.childForFieldName("left"), classLocals);
    }
  }
}

function visitClassNode(node: SyntaxNode, state: PythonBinderState): void {
  visitPythonExprNode(node.childForFieldName("superclasses"), state);
  if (state.error !== null) return;
  const body = node.childForFieldName("body");
  if (body === null) return;

  const classLocals = new Set<string>();
  state.scope.push({ kind: "class", locals: classLocals, globals: new Set() });
  try {
    for (const child of body.namedChildren) {
      if (child === null || state.error !== null) continue;
      visitPythonExprNode(child, state);
      recordClassBodyChildBinding(child, classLocals);
    }
  } finally {
    state.scope.pop();
  }
}

function visitComprehensionNode(node: SyntaxNode, state: PythonBinderState): void {
  const firstFor = node.namedChildren.find((c) => c?.type === "for_in_clause") ?? null;
  if (firstFor !== null) visitPythonExprNode(firstFor.childForFieldName("right"), state);
  if (state.error !== null) return;

  state.scope.push({ kind: "comprehension", locals: collectComprehensionLocals(node), globals: new Set() });
  try {
    for (const child of node.namedChildren) {
      if (child === null || state.error !== null) continue;
      if (child.type === "for_in_clause") {
        if (child.id !== firstFor?.id) visitPythonExprNode(child.childForFieldName("right"), state);
      } else {
        visitPythonExprNode(child, state);
      }
    }
  } finally {
    state.scope.pop();
  }
}

function visitAttributeNode(node: SyntaxNode, state: PythonBinderState): void {
  const obj = node.childForFieldName("object");
  const attr = node.childForFieldName("attribute");
  if (obj === null || attr === null) return;

  const fullChain = extractDottedChain(node);
  if (
    fullChain !== null &&
    !isObjectOfEnclosingAttribute(node) &&
    !state.scope.isShadowedByLocal(fullChain[0]!) &&
    matchesExposedModulePath(fullChain, state.modulePaths)
  ) {
    state.error = {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Exposed module reference '${fullChain.join(".")}' in '${state.fileIndex.file.workspacePath}' escapes as a value; refusing Python native renameSymbol fail-closed.`,
      evidence: {
        symbolId: state.target.symbolId,
        file: state.fileIndex.file.workspacePath,
        position: toOneBasedPosition(node.startPosition),
      },
    };
    return;
  }

  const objChain = extractDottedChain(obj);
  if (
    objChain !== null &&
    !state.scope.isShadowedByLocal(objChain[0]!) &&
    matchesExposedModulePath(objChain, state.modulePaths)
  ) {
    if (attr.text === state.target.shortName) recordPythonNodeEdit(state, attr, "namespace-member");
    return;
  }
  visitPythonExprNode(obj, state);
}

function visitIdentifierNode(node: SyntaxNode, state: PythonBinderState): void {
  const text = node.text;
  if (
    !isObjectOfEnclosingAttribute(node) &&
    !state.scope.isShadowedByLocal(text) &&
    matchesExposedModulePath([text], state.modulePaths)
  ) {
    state.error = {
      code: "UNSAFE_REFERENCE_PATTERN",
      message: `Imported module alias '${text}' in '${state.fileIndex.file.workspacePath}' escapes as a value; refusing Python native renameSymbol fail-closed.`,
      evidence: {
        symbolId: state.target.symbolId,
        file: state.fileIndex.file.workspacePath,
        position: toOneBasedPosition(node.startPosition),
      },
    };
    return;
  }
  if (!state.hasUnaliasedBinding || text !== state.target.shortName) return;
  if (state.scope.isShadowedByLocal(text)) return;
  if (state.scope.hasLocalBinding(state.newName)) {
    state.error = {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Renaming '${state.target.shortName}' to '${state.newName}' would be captured by a local binding named '${state.newName}' in '${state.fileIndex.file.workspacePath}'.`,
      evidence: {
        symbolId: state.target.symbolId,
        file: state.fileIndex.file.workspacePath,
        position: toOneBasedPosition(node.startPosition),
      },
    };
    return;
  }
  recordPythonNodeEdit(state, node, "reference");
}

function visitAssignmentLeftExpr(node: SyntaxNode, state: PythonBinderState): void {
  if (node.type === "attribute") {
    visitPythonExprNode(node.childForFieldName("object"), state);
    return;
  }
  if (node.type === "subscript") {
    visitPythonExprNode(node.childForFieldName("value"), state);
    visitPythonExprNode(node.childForFieldName("subscript"), state);
    return;
  }
  for (const child of node.namedChildren) {
    if (child !== null && child.type !== "identifier") visitAssignmentLeftExpr(child, state);
  }
}

function visitAssignmentLike(node: SyntaxNode, state: PythonBinderState): void {
  const left = node.childForFieldName("left");
  if (left !== null) {
    if (left.type === "identifier") {
      if (
        state.hasUnaliasedBinding &&
        left.text === state.target.shortName &&
        state.scope.isExplicitGlobalInCurrentFunction(left.text)
      ) {
        recordPythonNodeEdit(state, left, "reference");
      }
    } else {
      visitAssignmentLeftExpr(left, state);
    }
  }
  visitPythonExprNode(node.childForFieldName("type"), state);
  visitPythonExprNode(node.childForFieldName("right"), state);
}

function visitGlobalStatement(node: SyntaxNode, state: PythonBinderState): void {
  if (!state.hasUnaliasedBinding) return;
  for (const child of node.namedChildren) {
    if (child?.type === "identifier" && child.text === state.target.shortName) {
      recordPythonNodeEdit(state, child, "reference");
    }
  }
}

function visitDecoratedDefinition(node: SyntaxNode, state: PythonBinderState): void {
  for (const child of node.namedChildren) {
    if (child?.type === "decorator") visitPythonExprNode(child, state);
  }
  visitPythonExprNode(node.childForFieldName("definition"), state);
}

function visitForStatement(node: SyntaxNode, state: PythonBinderState): void {
  visitPythonExprNode(node.childForFieldName("right"), state);
  visitPythonExprNode(node.childForFieldName("body"), state);
  visitPythonExprNode(node.childForFieldName("alternative"), state);
}

const SPECIAL_VISITORS: Readonly<Record<string, (node: SyntaxNode, state: PythonBinderState) => void>> = {
  global_statement: visitGlobalStatement,
  decorated_definition: visitDecoratedDefinition,
  function_definition: visitFunctionNode,
  lambda: visitLambdaNode,
  class_definition: visitClassNode,
  keyword_argument: (node, state) => visitPythonExprNode(node.childForFieldName("value"), state),
  attribute: visitAttributeNode,
  assignment: visitAssignmentLike,
  augmented_assignment: visitAssignmentLike,
  named_expression: (node, state) => visitPythonExprNode(node.childForFieldName("value"), state),
  for_statement: visitForStatement,
  as_pattern: (node, state) => visitPythonExprNode(node.namedChildren[0] ?? null, state),
  identifier: visitIdentifierNode,
};

export function visitPythonExprNode(node: SyntaxNode | null, state: PythonBinderState): void {
  if (node === null || state.error !== null || SKIP_NODE_TYPES.has(node.type)) return;
  if (COMPREHENSION_NODE_TYPES.has(node.type)) {
    visitComprehensionNode(node, state);
    return;
  }
  const handler = SPECIAL_VISITORS[node.type];
  if (handler !== undefined) {
    handler(node, state);
    return;
  }
  for (const child of node.namedChildren) {
    if (child !== null && state.error === null) visitPythonExprNode(child, state);
  }
}
