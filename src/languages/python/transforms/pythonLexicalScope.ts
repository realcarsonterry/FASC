import { walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";

const CONTAINER_PATTERN_TYPES: ReadonlySet<string> = new Set([
  "pattern_list",
  "tuple_pattern",
  "list_pattern",
  "list_splat_pattern",
  "dictionary_splat_pattern",
  "splat_pattern",
  "parenthesized_expression",
  "as_pattern_target",
  "case_pattern",
  "union_pattern",
]);

export interface PythonFunctionScopeInfo {
  readonly locals: ReadonlySet<string>;
  readonly globals: ReadonlySet<string>;
  readonly nonlocals: ReadonlySet<string>;
}

function collectComplexPatternNames(node: SyntaxNode, out: Set<string>): void {
  if (node.type === "as_pattern") {
    collectPatternTargetNames(node.childForFieldName("alias"), out);
    return;
  }
  if (node.type === "keyword_pattern") {
    collectPatternTargetNames(node.namedChildren[1] ?? null, out);
    return;
  }
  if (node.type === "class_pattern") {
    for (let i = 1; i < node.namedChildren.length; i += 1) {
      collectPatternTargetNames(node.namedChildren[i] ?? null, out);
    }
    return;
  }
  if (node.type === "dict_pattern") {
    for (const child of node.namedChildren) {
      if (child !== null && child.type !== "string" && child.type !== "integer") {
        collectPatternTargetNames(child, out);
      }
    }
  }
}

export function collectPatternTargetNames(node: SyntaxNode | null, out: Set<string>): void {
  if (node === null) return;
  if (node.type === "identifier") {
    if (node.text !== "_") out.add(node.text);
    return;
  }
  if (CONTAINER_PATTERN_TYPES.has(node.type)) {
    for (const child of node.namedChildren) {
      collectPatternTargetNames(child, out);
    }
    return;
  }
  collectComplexPatternNames(node, out);
}

function collectSingleParameterName(child: SyntaxNode, out: Set<string>): void {
  if (child.type === "identifier") {
    out.add(child.text);
    return;
  }
  if (child.type === "default_parameter" || child.type === "typed_default_parameter") {
    collectPatternTargetNames(child.childForFieldName("name"), out);
    return;
  }
  if (child.type === "typed_parameter") {
    const typeNode = child.childForFieldName("type");
    for (const inner of child.namedChildren) {
      if (inner !== null && inner.id !== typeNode?.id && inner.type !== "comment") {
        collectPatternTargetNames(inner, out);
      }
    }
    return;
  }
  if (
    child.type === "list_splat_pattern" ||
    child.type === "dictionary_splat_pattern" ||
    child.type === "tuple_pattern"
  ) {
    collectPatternTargetNames(child, out);
  }
}

export function collectParameterNames(paramsNode: SyntaxNode | null, out: Set<string>): void {
  if (paramsNode === null) return;
  for (const child of paramsNode.namedChildren) {
    if (child !== null && child.type !== "comment") {
      collectSingleParameterName(child, out);
    }
  }
}

function collectImportLocalNames(node: SyntaxNode, out: Set<string>): void {
  for (const nameNode of node.childrenForFieldName("name")) {
    if (nameNode === null) continue;
    if (nameNode.type === "aliased_import") {
      const alias = nameNode.childForFieldName("alias")?.text;
      if (alias !== undefined) out.add(alias);
    } else if (nameNode.type === "dotted_name") {
      const local =
        node.type === "import_statement"
          ? (nameNode.text.split(".")[0] ?? nameNode.text)
          : nameNode.text;
      if (local.length > 0) out.add(local);
    } else if (nameNode.type === "identifier") {
      out.add(nameNode.text);
    }
  }
}

function collectWalrusTargets(node: SyntaxNode, out: Set<string>): void {
  walkSyntaxTree(node, (cur) => {
    const isNested =
      cur.id !== node.id &&
      (cur.type === "function_definition" ||
        cur.type === "lambda" ||
        cur.type === "class_definition");
    if (isNested) return false;
    if (cur.type === "named_expression") {
      collectPatternTargetNames(cur.childForFieldName("name"), out);
    }
    return true;
  });
}

const COMPREHENSION_TYPES: ReadonlySet<string> = new Set([
  "list_comprehension",
  "dictionary_comprehension",
  "set_comprehension",
  "generator_expression",
]);

function recordPatternClauseBindings(node: SyntaxNode, bindings: Set<string>): void {
  if (node.type === "except_clause") {
    for (const child of node.namedChildren) {
      if (child?.type === "as_pattern") collectPatternTargetNames(child.childForFieldName("alias"), bindings);
    }
    return;
  }
  if (node.type === "case_clause") {
    for (const child of node.namedChildren) {
      if (child?.type === "case_pattern") collectPatternTargetNames(child, bindings);
    }
  }
}

function recordClauseBinding(node: SyntaxNode, bindings: Set<string>): void {
  if (node.type === "assignment" || node.type === "augmented_assignment" || node.type === "for_statement") {
    collectPatternTargetNames(node.childForFieldName("left"), bindings);
    return;
  }
  if (node.type === "named_expression") {
    collectPatternTargetNames(node.childForFieldName("name"), bindings);
    return;
  }
  if (node.type === "with_item") {
    const val = node.childForFieldName("value");
    if (val?.type === "as_pattern") collectPatternTargetNames(val.childForFieldName("alias"), bindings);
    return;
  }
  recordPatternClauseBindings(node, bindings);
}

function collectIdentifierChildren(node: SyntaxNode, out: Set<string>): void {
  for (const child of node.namedChildren) {
    if (child?.type === "identifier") out.add(child.text);
  }
}

function recordBodyNodeBinding(
  node: SyntaxNode,
  bindings: Set<string>,
  globals: Set<string>,
  nonlocals: Set<string>,
): boolean {
  if (node.type === "function_definition" || node.type === "class_definition") {
    const name = node.childForFieldName("name")?.text;
    if (name !== undefined) bindings.add(name);
    return false;
  }
  if (node.type === "lambda") return false;
  if (COMPREHENSION_TYPES.has(node.type)) {
    collectWalrusTargets(node, bindings);
    return false;
  }
  if (node.type === "global_statement") {
    collectIdentifierChildren(node, globals);
    return false;
  }
  if (node.type === "nonlocal_statement") {
    collectIdentifierChildren(node, nonlocals);
    return false;
  }
  if (node.type === "import_statement" || node.type === "import_from_statement") {
    collectImportLocalNames(node, bindings);
    return false;
  }
  recordClauseBinding(node, bindings);
  return true;
}

export function analyzePythonFunctionScope(fnNode: SyntaxNode): PythonFunctionScopeInfo {
  const bindings = new Set<string>();
  const globals = new Set<string>();
  const nonlocals = new Set<string>();
  collectParameterNames(fnNode.childForFieldName("parameters"), bindings);

  const body = fnNode.childForFieldName("body");
  if (body !== null) {
    walkSyntaxTree(body, (node) =>
      node.id === body.id ? true : recordBodyNodeBinding(node, bindings, globals, nonlocals),
    );
  }

  const locals = new Set<string>();
  for (const name of bindings) {
    if (!globals.has(name) && !nonlocals.has(name)) locals.add(name);
  }
  return { locals, globals, nonlocals };
}

export function collectComprehensionLocals(compNode: SyntaxNode): ReadonlySet<string> {
  const locals = new Set<string>();
  for (const child of compNode.namedChildren) {
    if (child?.type === "for_in_clause") {
      collectPatternTargetNames(child.childForFieldName("left"), locals);
    }
  }
  return locals;
}

export interface PythonScopeFrame {
  readonly kind: "function" | "class" | "comprehension";
  readonly locals: ReadonlySet<string>;
  readonly globals: ReadonlySet<string>;
}

export class PythonLexicalScopeStack {
  private readonly frames: PythonScopeFrame[] = [];

  push(frame: PythonScopeFrame): void {
    this.frames.push(frame);
  }

  pop(): void {
    this.frames.pop();
  }

  isShadowedByLocal(name: string): boolean {
    if (this.frames.length === 0) return false;
    const top = this.frames[this.frames.length - 1]!;
    if (top.kind === "function" && top.globals.has(name)) return false;
    if (top.kind === "class" && top.locals.has(name)) return true;

    for (let i = this.frames.length - 1; i >= 0; i -= 1) {
      const frame = this.frames[i]!;
      if (frame.kind === "class" && i < this.frames.length - 1) continue;
      if (frame.kind === "function" && frame.globals.has(name)) return false;
      if (frame.locals.has(name)) return true;
    }
    return false;
  }

  hasLocalBinding(name: string): boolean {
    return this.isShadowedByLocal(name);
  }

  isExplicitGlobalInCurrentFunction(name: string): boolean {
    if (this.frames.length === 0) return false;
    const top = this.frames[this.frames.length - 1]!;
    return top.kind === "function" && top.globals.has(name);
  }
}
