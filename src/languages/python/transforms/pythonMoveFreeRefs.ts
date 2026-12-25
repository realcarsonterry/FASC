import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { RefactoringSourcePosition } from "../../contracts/public.js";
import {
  PythonLexicalScopeStack,
  analyzePythonFunctionScope,
  collectComprehensionLocals,
  collectParameterNames,
  collectPatternTargetNames,
} from "./pythonLexicalScope.js";
import type { PythonFileIndex, PythonTopLevelDecl } from "./pythonModuleIndex.js";

const SKIP_FREE_REF_NODE_TYPES: ReadonlySet<string> = new Set([
  "string",
  "comment",
  "import_statement",
  "import_from_statement",
  "future_import_statement",
  "global_statement",
  "nonlocal_statement",
]);

const COMPREHENSION_TYPES: ReadonlySet<string> = new Set([
  "list_comprehension",
  "dictionary_comprehension",
  "set_comprehension",
  "generator_expression",
]);

export interface PythonFreeRefScanResult {
  readonly freeRefs: ReadonlyMap<string, RefactoringSourcePosition>;
  readonly globalRefs: ReadonlyMap<string, RefactoringSourcePosition>;
  readonly stringAnnotationPos: RefactoringSourcePosition | null;
  readonly hasTypeAnnotations: boolean;
}

interface FreeRefCollectorState {
  readonly scope: PythonLexicalScopeStack;
  readonly freeRefs: Map<string, RefactoringSourcePosition>;
  readonly globalRefs: Map<string, RefactoringSourcePosition>;
  stringAnnotationPos: RefactoringSourcePosition | null;
  hasTypeAnnotations: boolean;
}

function scanTypeAnnotation(node: SyntaxNode | null, state: FreeRefCollectorState): void {
  if (node === null) return;
  state.hasTypeAnnotations = true;
  walkSyntaxTree(node, (cur) => {
    if (cur.type === "string" && state.stringAnnotationPos === null) {
      state.stringAnnotationPos = toOneBasedPosition(cur.startPosition);
      return false;
    }
    return true;
  });
  collectFreeRefsInNode(node, state);
}

function collectFunctionParams(params: SyntaxNode | null, state: FreeRefCollectorState): void {
  if (params === null) return;
  for (const p of params.namedChildren) {
    if (p === null) continue;
    if (p.type === "default_parameter" || p.type === "typed_default_parameter") {
      scanTypeAnnotation(p.childForFieldName("type"), state);
      collectFreeRefsInNode(p.childForFieldName("value"), state);
    } else if (p.type === "typed_parameter") {
      scanTypeAnnotation(p.childForFieldName("type"), state);
    }
  }
}

function collectInFunction(node: SyntaxNode, state: FreeRefCollectorState): void {
  collectFunctionParams(node.childForFieldName("parameters"), state);
  scanTypeAnnotation(node.childForFieldName("return_type"), state);

  const info = analyzePythonFunctionScope(node);
  for (const globalName of info.globals) {
    if (!state.globalRefs.has(globalName)) {
      state.globalRefs.set(globalName, toOneBasedPosition(node.startPosition));
    }
  }
  state.scope.push({ kind: "function", locals: info.locals, globals: info.globals });
  try {
    collectFreeRefsInNode(node.childForFieldName("body"), state);
  } finally {
    state.scope.pop();
  }
}

function collectInLambda(node: SyntaxNode, state: FreeRefCollectorState): void {
  const params = node.childForFieldName("parameters");
  const locals = new Set<string>();
  collectParameterNames(params, locals);
  if (params !== null) {
    for (const p of params.namedChildren) {
      if (p?.type === "default_parameter") collectFreeRefsInNode(p.childForFieldName("value"), state);
    }
  }
  state.scope.push({ kind: "function", locals, globals: new Set() });
  try {
    collectFreeRefsInNode(node.childForFieldName("body"), state);
  } finally {
    state.scope.pop();
  }
}

function collectInComprehension(node: SyntaxNode, state: FreeRefCollectorState): void {
  const firstFor = node.namedChildren.find((c) => c?.type === "for_in_clause") ?? null;
  if (firstFor !== null) collectFreeRefsInNode(firstFor.childForFieldName("right"), state);
  state.scope.push({ kind: "comprehension", locals: collectComprehensionLocals(node), globals: new Set() });
  try {
    for (const child of node.namedChildren) {
      if (child === null) continue;
      if (child.type === "for_in_clause") {
        if (child.id !== firstFor?.id) collectFreeRefsInNode(child.childForFieldName("right"), state);
      } else {
        collectFreeRefsInNode(child, state);
      }
    }
  } finally {
    state.scope.pop();
  }
}

function recordClassChildBinding(child: SyntaxNode, classLocals: Set<string>): void {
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

function collectInClass(node: SyntaxNode, state: FreeRefCollectorState): void {
  collectFreeRefsInNode(node.childForFieldName("superclasses"), state);
  const body = node.childForFieldName("body");
  if (body === null) return;
  const classLocals = new Set<string>();
  state.scope.push({ kind: "class", locals: classLocals, globals: new Set() });
  try {
    for (const child of body.namedChildren) {
      if (child === null) continue;
      collectFreeRefsInNode(child, state);
      recordClassChildBinding(child, classLocals);
    }
  } finally {
    state.scope.pop();
  }
}

function collectInAssignLeft(node: SyntaxNode, state: FreeRefCollectorState): void {
  if (node.type === "attribute") {
    collectFreeRefsInNode(node.childForFieldName("object"), state);
    return;
  }
  if (node.type === "subscript") {
    collectFreeRefsInNode(node.childForFieldName("value"), state);
    collectFreeRefsInNode(node.childForFieldName("subscript"), state);
    return;
  }
  for (const child of node.namedChildren) {
    if (child !== null && child.type !== "identifier") collectInAssignLeft(child, state);
  }
}

function collectInAssignment(node: SyntaxNode, state: FreeRefCollectorState): void {
  const left = node.childForFieldName("left");
  if (left !== null && left.type !== "identifier") collectInAssignLeft(left, state);
  scanTypeAnnotation(node.childForFieldName("type"), state);
  collectFreeRefsInNode(node.childForFieldName("right"), state);
}

function collectInFor(node: SyntaxNode, state: FreeRefCollectorState): void {
  collectFreeRefsInNode(node.childForFieldName("right"), state);
  collectFreeRefsInNode(node.childForFieldName("body"), state);
  collectFreeRefsInNode(node.childForFieldName("alternative"), state);
}

function recordFreeIdentifier(node: SyntaxNode, state: FreeRefCollectorState): void {
  if (state.scope.isShadowedByLocal(node.text)) return;
  if (!state.freeRefs.has(node.text)) {
    state.freeRefs.set(node.text, toOneBasedPosition(node.startPosition));
  }
}

const NODE_HANDLERS: Readonly<Record<string, (node: SyntaxNode, state: FreeRefCollectorState) => void>> = {
  function_definition: collectInFunction,
  lambda: collectInLambda,
  class_definition: collectInClass,
  identifier: recordFreeIdentifier,
  attribute: (node, state) => collectFreeRefsInNode(node.childForFieldName("object"), state),
  keyword_argument: (node, state) => collectFreeRefsInNode(node.childForFieldName("value"), state),
  assignment: collectInAssignment,
  augmented_assignment: collectInAssignment,
  for_statement: collectInFor,
  named_expression: (node, state) => collectFreeRefsInNode(node.childForFieldName("value"), state),
  as_pattern: (node, state) => collectFreeRefsInNode(node.namedChildren[0] ?? null, state),
};

function collectFreeRefsInNode(node: SyntaxNode | null, state: FreeRefCollectorState): void {
  if (node === null || SKIP_FREE_REF_NODE_TYPES.has(node.type)) return;
  if (COMPREHENSION_TYPES.has(node.type)) {
    collectInComprehension(node, state);
    return;
  }
  const handler = NODE_HANDLERS[node.type];
  if (handler !== undefined) {
    handler(node, state);
    return;
  }
  for (const child of node.namedChildren) {
    if (child !== null) collectFreeRefsInNode(child, state);
  }
}

function createEmptyCollectorState(): FreeRefCollectorState {
  return {
    scope: new PythonLexicalScopeStack(),
    freeRefs: new Map(),
    globalRefs: new Map(),
    stringAnnotationPos: null,
    hasTypeAnnotations: false,
  };
}

export function scanPythonFunctionFreeRefs(statementNode: SyntaxNode): PythonFreeRefScanResult {
  const state = createEmptyCollectorState();
  collectFreeRefsInNode(statementNode, state);
  return {
    freeRefs: state.freeRefs,
    globalRefs: state.globalRefs,
    stringAnnotationPos: state.stringAnnotationPos,
    hasTypeAnnotations: state.hasTypeAnnotations,
  };
}

export function collectRemainingSourceFreeRefs(
  sourceFileIndex: PythonFileIndex,
  target: PythonTopLevelDecl,
): ReadonlySet<string> {
  const state = createEmptyCollectorState();
  for (const child of sourceFileIndex.file.tree.rootNode.namedChildren) {
    if (child === null || child.id === target.statementNode.id) continue;
    if (child.type === "expression_statement") {
      const assign = child.firstNamedChild;
      if (assign?.type === "assignment" && assign.childForFieldName("left")?.text === "__all__") {
        continue;
      }
    }
    collectFreeRefsInNode(child, state);
  }
  return new Set(state.freeRefs.keys());
}
