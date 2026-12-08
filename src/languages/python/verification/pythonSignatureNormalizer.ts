import { walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";

const PUBLIC_DUNDER_METHODS: ReadonlySet<string> = new Set([
  "__init__",
  "__new__",
  "__call__",
  "__enter__",
  "__exit__",
  "__aenter__",
  "__aexit__",
  "__iter__",
  "__next__",
  "__len__",
  "__getitem__",
]);
const NO_SPACE_BEFORE: ReadonlySet<string> = new Set([",", ")", "]", "}", ".", ":"]);
const NO_SPACE_AFTER: ReadonlySet<string> = new Set(["(", "[", "{", "."]);

export function unwrapDecoratedNode(node: SyntaxNode): SyntaxNode {
  return node.type === "decorated_definition"
    ? (node.childForFieldName("definition") ?? node)
    : node;
}

function collectAstTokens(node: SyntaxNode): readonly string[] {
  const tokens: string[] = [];
  walkSyntaxTree(node, (current) => {
    if (current.type === "comment") {
      return false;
    }
    if (current.type === "string") {
      tokens.push(current.text);
      return false;
    }
    if (current.childCount === 0) {
      const trimmed = current.text.replace(/\s+/g, " ").trim();
      if (trimmed.length > 0) {
        tokens.push(trimmed);
      }
      return false;
    }
    return true;
  });
  return tokens;
}

function shouldInsertSpace(prev: string, next: string): boolean {
  if (NO_SPACE_BEFORE.has(next) || NO_SPACE_AFTER.has(prev)) {
    return false;
  }
  if (next === "(" && /^[A-Za-z0-9_\]\)]+$/.test(prev)) {
    return false;
  }
  if (next === "[" && /^[A-Za-z0-9_]+$/.test(prev)) {
    return false;
  }
  return true;
}

export function normalizePythonAstExpr(node: SyntaxNode | null): string {
  if (node === null) return "";
  const tokens = collectAstTokens(node);
  if (tokens.length === 0) return "";

  let out = tokens[0] ?? "";
  for (let i = 1; i < tokens.length; i += 1) {
    const prev = tokens[i - 1] ?? "";
    const curr = tokens[i] ?? "";
    out += shouldInsertSpace(prev, curr) ? ` ${curr}` : curr;
  }
  return out;
}

function formatSingleParameter(paramNode: SyntaxNode): string {
  switch (paramNode.type) {
    case "identifier":
      return paramNode.text;
    case "typed_parameter": {
      const typeNode = paramNode.childForFieldName("type");
      const targetNode = paramNode.namedChildren.find(
        (child) => child !== null && child.id !== typeNode?.id && child.type !== "comment",
      );
      const targetText =
        targetNode !== undefined && targetNode !== null ? formatSingleParameter(targetNode) : "";
      const typeText = normalizePythonAstExpr(typeNode);
      return typeText.length > 0 ? `${targetText}: ${typeText}` : targetText;
    }
    case "default_parameter": {
      const nameText = normalizePythonAstExpr(paramNode.childForFieldName("name"));
      const valText = normalizePythonAstExpr(paramNode.childForFieldName("value"));
      return `${nameText}=${valText}`;
    }
    case "typed_default_parameter": {
      const nameText = normalizePythonAstExpr(paramNode.childForFieldName("name"));
      const typeText = normalizePythonAstExpr(paramNode.childForFieldName("type"));
      const valText = normalizePythonAstExpr(paramNode.childForFieldName("value"));
      return `${nameText}: ${typeText}=${valText}`;
    }
    case "list_splat_pattern":
      return `*${normalizePythonAstExpr(paramNode.firstNamedChild)}`;
    case "dictionary_splat_pattern":
      return `**${normalizePythonAstExpr(paramNode.firstNamedChild)}`;
    case "positional_separator":
      return "/";
    case "keyword_separator":
      return "*";
    default:
      return normalizePythonAstExpr(paramNode);
  }
}

export function formatPythonFunctionSignature(fnNode: SyntaxNode): string {
  const isAsync = fnNode.child(0)?.type === "async";
  const paramsNode = fnNode.childForFieldName("parameters");
  const params: string[] = [];
  if (paramsNode !== null) {
    for (const child of paramsNode.namedChildren) {
      if (child === null || child.type === "comment") continue;
      params.push(formatSingleParameter(child));
    }
  }
  const returnType = normalizePythonAstExpr(fnNode.childForFieldName("return_type"));
  const prefix = isAsync ? "async def" : "def";
  return returnType.length > 0
    ? `${prefix}(${params.join(", ")}) -> ${returnType}`
    : `${prefix}(${params.join(", ")})`;
}

export function formatPythonClassSignature(classNode: SyntaxNode): string {
  const superclassesNode = classNode.childForFieldName("superclasses");
  const bases: string[] = [];
  if (superclassesNode !== null) {
    for (const child of superclassesNode.namedChildren) {
      if (child === null || child.type === "comment") continue;
      bases.push(normalizePythonAstExpr(child));
    }
  }

  const methods: string[] = [];
  const body = classNode.childForFieldName("body");
  if (body !== null) {
    for (const rawChild of body.namedChildren) {
      if (rawChild === null) continue;
      const member = unwrapDecoratedNode(rawChild);
      if (member.type !== "function_definition") continue;
      const name = member.childForFieldName("name")?.text;
      if (name === undefined) continue;
      if (!name.startsWith("_") || PUBLIC_DUNDER_METHODS.has(name)) {
        methods.push(`${name}:${formatPythonFunctionSignature(member)}`);
      }
    }
  }
  methods.sort();
  return `class(${bases.join(", ")}){${methods.join("; ")}}`;
}
