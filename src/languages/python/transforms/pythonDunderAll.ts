import { toOneBasedPosition, walkSyntaxTree } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { RefactoringSourcePosition } from "../../contracts/public.js";

export interface PythonDunderAllEntry {
  readonly value: string;
  readonly innerStart: number;
  readonly innerEnd: number;
  readonly line: number;
  readonly column: number;
}

export type PythonDunderAllInfo =
  | { readonly kind: "none" }
  | { readonly kind: "dynamic"; readonly position: RefactoringSourcePosition; readonly reason: string }
  | { readonly kind: "static"; readonly entries: readonly PythonDunderAllEntry[] };

function parseStaticAllStringNode(node: SyntaxNode): PythonDunderAllEntry | null {
  if (node.type !== "string") return null;
  const text = node.text;
  if (text.length < 2) return null;
  const first = text[0];
  const last = text[text.length - 1];
  if ((first !== "'" && first !== '"') || first !== last) return null;
  if (text.startsWith("'''") || text.startsWith('"""')) return null;
  const inner = text.slice(1, -1);
  if (inner.length === 0 || inner.includes("\\") || inner.includes("\n") || inner.includes("\r")) {
    return null;
  }
  const pos = toOneBasedPosition(node.startPosition);
  return {
    value: inner,
    innerStart: node.startIndex + 1,
    innerEnd: node.endIndex - 1,
    line: pos.line,
    column: pos.column,
  };
}

function inspectDunderAllAssignment(assign: SyntaxNode): PythonDunderAllInfo {
  const pos = toOneBasedPosition(assign.startPosition);
  const right = assign.childForFieldName("right");
  if (right === null || (right.type !== "list" && right.type !== "tuple")) {
    return { kind: "dynamic", position: pos, reason: "__all__ is not a static list or tuple literal." };
  }
  const entries: PythonDunderAllEntry[] = [];
  for (const child of right.namedChildren) {
    if (child === null || child.type === "comment") continue;
    const parsed = parseStaticAllStringNode(child);
    if (parsed === null) {
      return {
        kind: "dynamic",
        position: toOneBasedPosition(child.startPosition),
        reason: "__all__ contains a non-literal or non-simple string element.",
      };
    }
    entries.push(parsed);
  }
  return { kind: "static", entries };
}

function scanDunderAllMutations(root: SyntaxNode): PythonDunderAllInfo | null {
  let mutation: PythonDunderAllInfo | null = null;
  walkSyntaxTree(root, (node) => {
    if (mutation !== null) return false;
    if (node.type === "augmented_assignment" && node.childForFieldName("left")?.text === "__all__") {
      mutation = { kind: "dynamic", position: toOneBasedPosition(node.startPosition), reason: "__all__ is dynamically augmented." };
      return false;
    }
    if (node.type === "attribute" && node.childForFieldName("object")?.text === "__all__") {
      mutation = { kind: "dynamic", position: toOneBasedPosition(node.startPosition), reason: "__all__ is mutated via attribute access." };
      return false;
    }
    if (node.type === "assignment" && node.childForFieldName("left")?.text === "__all__") {
      const parentIsTopExpr = node.parent?.type === "expression_statement" && node.parent.parent?.type === "module";
      if (!parentIsTopExpr) {
        mutation = { kind: "dynamic", position: toOneBasedPosition(node.startPosition), reason: "__all__ is assigned outside module top level." };
        return false;
      }
    }
    return true;
  });
  return mutation;
}

export function analyzePythonDunderAll(root: SyntaxNode): PythonDunderAllInfo {
  const mutation = scanDunderAllMutations(root);
  if (mutation !== null) return mutation;

  let result: PythonDunderAllInfo = { kind: "none" };
  for (const child of root.namedChildren) {
    if (child?.type !== "expression_statement") continue;
    const assign = child.firstNamedChild;
    if (assign?.type !== "assignment" || assign.childForFieldName("left")?.text !== "__all__") continue;
    if (result.kind !== "none") {
      return { kind: "dynamic", position: toOneBasedPosition(assign.startPosition), reason: "__all__ is assigned multiple times." };
    }
    result = inspectDunderAllAssignment(assign);
  }
  return result;
}
