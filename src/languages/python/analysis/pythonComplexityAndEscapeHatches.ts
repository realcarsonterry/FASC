import {
  collectComments,
  collectEffectiveCodeLineSet,
  countLinesInRange,
  toOneBasedPosition,
  walkSyntaxTree,
} from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type {
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
} from "../../contracts/public.js";
import type { ParsedPythonFile } from "../runtime/pythonProjectContext.js";

const STRING_NODE_TYPES: ReadonlySet<string> = new Set(["string", "concatenated_string"]);
const BRANCH_NODE_TYPES: ReadonlySet<string> = new Set([
  "if_statement",
  "elif_clause",
  "for_statement",
  "while_statement",
  "except_clause",
  "conditional_expression",
  "boolean_operator",
  "if_clause",
  "case_clause",
]);

const TYPE_IGNORE_PATTERN = /^#\s*(?:type:\s*ignore|pyright:\s*ignore)\b/i;
const NOQA_PATTERN = /^#\s*noqa\b/i;
const PYLINT_DISABLE_PATTERN = /^#\s*pylint:\s*disable\s*=/i;

export function isStandaloneDocstringStatement(node: SyntaxNode): boolean {
  if (node.type !== "expression_statement" || node.namedChildCount !== 1) {
    return false;
  }
  const onlyChild = node.firstNamedChild;
  if (onlyChild === null || !STRING_NODE_TYPES.has(onlyChild.type)) {
    return false;
  }
  const parentType = node.parent?.type;
  return parentType === "module" || parentType === "block";
}

export function collectPythonEffectiveLineSet(root: SyntaxNode): ReadonlySet<number> {
  return collectEffectiveCodeLineSet(root, {
    stringNodeTypes: STRING_NODE_TYPES,
    skipNode: isStandaloneDocstringStatement,
  });
}

export function computePythonFunctionComplexity(fnNode: SyntaxNode): number {
  let complexity = 1;
  walkSyntaxTree(fnNode, (node) => {
    if (
      node.id !== fnNode.id &&
      (node.type === "function_definition" || node.type === "class_definition")
    ) {
      return false;
    }
    if (node.id !== fnNode.id && BRANCH_NODE_TYPES.has(node.type)) {
      complexity += 1;
    }
    return true;
  });
  return complexity;
}

function resolveQualifiedFunctionName(fnNode: SyntaxNode): string {
  const ownName = fnNode.childForFieldName("name")?.text ?? "<anonymous>";
  const owners: string[] = [];
  let current: SyntaxNode | null = fnNode.parent;
  while (current !== null) {
    if (current.type === "class_definition") {
      const clsName = current.childForFieldName("name")?.text;
      if (clsName !== undefined) {
        owners.unshift(clsName);
      }
    }
    current = current.parent;
  }
  return owners.length > 0 ? `${owners.join(".")}.${ownName}` : ownName;
}

export function measurePythonFileComplexity(
  file: ParsedPythonFile,
): UnifiedFileComplexityMetrics {
  const root = file.tree.rootNode;
  const effectiveLineSet = collectPythonEffectiveLineSet(root);

  let maxFunctionLines = 0;
  let maxFunctionLinesName: string | null = null;
  let maxFunctionLinesLine: number | null = null;
  let maxCyclomaticComplexity = 0;
  let maxComplexityFunctionName: string | null = null;
  let maxComplexityFunctionLine: number | null = null;

  walkSyntaxTree(root, (node) => {
    if (node.type !== "function_definition") return true;
    const startLine = node.startPosition.row + 1;
    const endLine = node.endPosition.row + 1;
    const fnLines = countLinesInRange(effectiveLineSet, startLine, endLine);
    const fnComplexity = computePythonFunctionComplexity(node);
    const fnName = resolveQualifiedFunctionName(node);

    if (fnLines > maxFunctionLines) {
      maxFunctionLines = fnLines;
      maxFunctionLinesName = fnName;
      maxFunctionLinesLine = startLine;
    }
    if (fnComplexity > maxCyclomaticComplexity) {
      maxCyclomaticComplexity = fnComplexity;
      maxComplexityFunctionName = fnName;
      maxComplexityFunctionLine = startLine;
    }
    return true;
  });

  return {
    file: file.workspacePath,
    effectiveLines: effectiveLineSet.size,
    maxFunctionLines,
    maxFunctionLinesName,
    maxFunctionLinesLine,
    maxCyclomaticComplexity,
    maxComplexityFunctionName,
    maxComplexityFunctionLine,
  };
}

function scanCommentEscapeHatches(
  file: ParsedPythonFile,
  out: UnifiedEscapeHatchFinding[],
): void {
  for (const commentNode of collectComments(file.tree.rootNode)) {
    const text = commentNode.text.trim();
    const position = toOneBasedPosition(commentNode.startPosition);
    if (TYPE_IGNORE_PATTERN.test(text)) {
      out.push({
        category: "checker_suppression",
        rawKind: "py_type_ignore",
        file: file.workspacePath,
        position,
        detail: "Type-checker suppression comment (# type: ignore / # pyright: ignore).",
      });
    } else if (NOQA_PATTERN.test(text)) {
      out.push({
        category: "linter_suppression",
        rawKind: "py_noqa",
        file: file.workspacePath,
        position,
        detail: "Linter suppression comment (# noqa).",
      });
    } else if (PYLINT_DISABLE_PATTERN.test(text)) {
      out.push({
        category: "linter_suppression",
        rawKind: "py_pylint_disable",
        file: file.workspacePath,
        position,
        detail: "Linter suppression comment (# pylint: disable=...).",
      });
    }
  }
}

function isBroadExceptionValue(valueNode: SyntaxNode | null): boolean {
  if (valueNode === null) return true;
  const unwrapped =
    valueNode.type === "as_pattern" ? (valueNode.firstNamedChild ?? valueNode) : valueNode;
  if (unwrapped.type === "identifier") {
    return unwrapped.text === "Exception" || unwrapped.text === "BaseException";
  }
  if (unwrapped.type === "tuple") {
    return unwrapped.namedChildren.some(
      (child) =>
        child !== null &&
        child.type === "identifier" &&
        (child.text === "Exception" || child.text === "BaseException"),
    );
  }
  return false;
}

function isSwallowedExceptClause(exceptNode: SyntaxNode): boolean {
  if (!isBroadExceptionValue(exceptNode.childForFieldName("value"))) {
    return false;
  }
  if (collectComments(exceptNode).length > 0) {
    return false;
  }
  const block = exceptNode.namedChildren.find((child) => child?.type === "block") ?? null;
  if (block === null) return false;

  const statements = block.namedChildren.filter(
    (child): child is SyntaxNode => child !== null && child.type !== "comment",
  );
  if (statements.length === 0) return false;

  return statements.every((stmt) => {
    if (stmt.type === "pass_statement") return true;
    return stmt.type === "expression_statement" && stmt.firstNamedChild?.type === "ellipsis";
  });
}

function scanAnyAnnotationsInTypeNode(
  file: ParsedPythonFile,
  typeNode: SyntaxNode,
  out: UnifiedEscapeHatchFinding[],
): void {
  walkSyntaxTree(typeNode, (node) => {
    const isAttrAny = node.type === "attribute" && node.childForFieldName("attribute")?.text === "Any";
    const isIdentAny = node.type === "identifier" && node.text === "Any";
    if (isAttrAny || isIdentAny) {
      out.push({
        category: "type_bypass",
        rawKind: "py_any_annotation",
        file: file.workspacePath,
        position: toOneBasedPosition(node.startPosition),
        detail: "Explicit Any type annotation weakens static type verification.",
      });
      return false;
    }
    return node.type !== "attribute";
  });
}

export function scanPythonFileEscapeHatches(
  file: ParsedPythonFile,
): readonly UnifiedEscapeHatchFinding[] {
  const findings: UnifiedEscapeHatchFinding[] = [];
  scanCommentEscapeHatches(file, findings);

  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (node.type === "type") {
      scanAnyAnnotationsInTypeNode(file, node, findings);
      return false;
    }
    if (node.type === "except_clause" && isSwallowedExceptClause(node)) {
      findings.push({
        category: "swallowed_error",
        rawKind: "py_bare_except_pass",
        file: file.workspacePath,
        position: toOneBasedPosition(node.startPosition),
        detail: "Broad except handler with pass/... and no explanatory comment swallows errors.",
      });
    }
    return true;
  });

  return findings.sort((left, right) =>
    left.position.line !== right.position.line
      ? left.position.line - right.position.line
      : left.position.column - right.position.column,
  );
}
