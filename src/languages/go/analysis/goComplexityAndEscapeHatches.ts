import {
  collectComments,
  collectEffectiveCodeLineSet,
  countLinesInRange,
  toOneBasedPosition,
  walkSyntaxTree,
} from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  UnifiedEscapeHatchFinding,
  UnifiedFileComplexityMetrics,
} from "../../contracts/public.js";
import type { ParsedGoFile } from "../runtime/goProjectContext.js";

const NOLINT_PATTERN = /^\/\/\s*nolint(?:\b|:|\s|$)/i;

const COMPLEXITY_BRANCH_NODE_TYPES = new Set<string>([
  "if_statement",
  "for_statement",
  "expression_case",
  "type_case",
  "communication_case",
]);

function extractCallableName(node: SyntaxNode): string {
  const nameNode = node.childForFieldName("name");
  const baseName = nameNode?.text ?? "<anonymous>";
  if (node.type !== "method_declaration") {
    return baseName;
  }
  const receiver = node.childForFieldName("receiver");
  if (receiver === null) return baseName;
  let owner = "";
  walkSyntaxTree(receiver, (child) => {
    if (owner.length === 0 && child.type === "type_identifier") {
      owner = child.text;
    }
  });
  return owner.length > 0 ? `${owner}.${baseName}` : baseName;
}

export function computeGoCallableComplexity(callableNode: SyntaxNode): number {
  let complexity = 1;
  walkSyntaxTree(callableNode, (node) => {
    if (node === callableNode) return;
    if (COMPLEXITY_BRANCH_NODE_TYPES.has(node.type)) {
      complexity += 1;
      return;
    }
    if (node.type === "binary_expression") {
      const op = node.childForFieldName("operator")?.text;
      if (op === "&&" || op === "||") {
        complexity += 1;
      }
    }
  });
  return complexity;
}

export function collectGoFileComplexity(file: ParsedGoFile): UnifiedFileComplexityMetrics {
  const effectiveLineSet = collectEffectiveCodeLineSet(file.tree.rootNode);
  const effectiveLines = effectiveLineSet.size;
  let maxFunctionLines = 0;
  let maxFunctionLinesName: string | null = null;
  let maxFunctionLinesLine: number | null = null;
  let maxCyclomaticComplexity = 0;
  let maxComplexityFunctionName: string | null = null;
  let maxComplexityFunctionLine: number | null = null;

  walkSyntaxTree(file.tree.rootNode, (node) => {
    if (node.type !== "function_declaration" && node.type !== "method_declaration") {
      return;
    }
    const fnName = extractCallableName(node);
    const startLine = toOneBasedPosition(node.startPosition).line;
    const endLine = toOneBasedPosition(node.endPosition).line;
    const fnLines = countLinesInRange(effectiveLineSet, startLine, endLine);
    const fnComplexity = computeGoCallableComplexity(node);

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
  });

  return {
    file: file.workspacePath,
    effectiveLines,
    maxFunctionLines,
    maxFunctionLinesName,
    maxFunctionLinesLine,
    maxCyclomaticComplexity,
    maxComplexityFunctionName,
    maxComplexityFunctionLine,
  };
}

function isEmptyGoBlock(blockNode: SyntaxNode | null): boolean {
  if (blockNode === null || blockNode.type !== "block") return false;
  for (let i = 0; i < blockNode.namedChildCount; i += 1) {
    const child = blockNode.namedChild(i);
    if (child === null || child.type === "comment") continue;
    if (child.type === "statement_list") {
      for (let j = 0; j < child.namedChildCount; j += 1) {
        const stmt = child.namedChild(j);
        if (stmt !== null && stmt.type !== "comment") {
          return false;
        }
      }
      continue;
    }
    return false;
  }
  return true;
}

function isErrNotNilCondition(conditionNode: SyntaxNode | null): boolean {
  if (conditionNode === null || conditionNode.type !== "binary_expression") return false;
  const op = conditionNode.childForFieldName("operator")?.text;
  if (op !== "!=") return false;
  const leftText = conditionNode.childForFieldName("left")?.text ?? "";
  const rightText = conditionNode.childForFieldName("right")?.text ?? "";
  const hasNil = leftText === "nil" || rightText === "nil";
  const other = leftText === "nil" ? rightText : leftText;
  return hasNil && /\berr\b|Err/i.test(other);
}

function isDiscardedCallAssignment(node: SyntaxNode): boolean {
  if (node.type !== "assignment_statement") return false;
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (left === null || right === null) return false;

  let hasBlankLhs = false;
  for (let i = 0; i < left.namedChildCount; i += 1) {
    const target = left.namedChild(i);
    if (target !== null && target.type === "identifier" && target.text === "_") {
      hasBlankLhs = true;
      break;
    }
  }
  if (!hasBlankLhs) return false;

  for (let i = 0; i < right.namedChildCount; i += 1) {
    const expr = right.namedChild(i);
    if (expr !== null && expr.type === "call_expression") {
      return true;
    }
  }
  return false;
}

function isUnsafePointerNode(node: SyntaxNode): boolean {
  if (node.type === "qualified_type") {
    return (
      node.childForFieldName("package")?.text === "unsafe" &&
      node.childForFieldName("name")?.text === "Pointer"
    );
  }
  if (node.type === "selector_expression") {
    return (
      node.childForFieldName("operand")?.text === "unsafe" &&
      node.childForFieldName("field")?.text === "Pointer"
    );
  }
  return false;
}

function scanGoNodeEscapeHatch(
  filePath: WorkspacePath,
  node: SyntaxNode,
  out: UnifiedEscapeHatchFinding[],
): void {
  if (node.type === "interface_type" && node.namedChildCount === 0) {
    out.push({
      category: "type_bypass",
      rawKind: "go_any_interface",
      file: filePath,
      position: toOneBasedPosition(node.startPosition),
      detail: "Empty 'interface{}' bypasses static Go type guarantees.",
    });
    return;
  }

  if (
    node.type === "type_identifier" &&
    node.text === "any" &&
    node.parent?.type !== "type_constraint"
  ) {
    out.push({
      category: "type_bypass",
      rawKind: "go_any_interface",
      file: filePath,
      position: toOneBasedPosition(node.startPosition),
      detail: "Untyped 'any' usage bypasses static Go type guarantees.",
    });
    return;
  }

  if (
    node.type === "if_statement" &&
    isErrNotNilCondition(node.childForFieldName("condition")) &&
    isEmptyGoBlock(node.childForFieldName("consequence"))
  ) {
    out.push({
      category: "swallowed_error",
      rawKind: "go_ignored_error",
      file: filePath,
      position: toOneBasedPosition(node.startPosition),
      detail: "Empty 'if err != nil {}' block swallows errors silently.",
    });
    return;
  }

  if (isDiscardedCallAssignment(node)) {
    out.push({
      category: "swallowed_error",
      rawKind: "go_ignored_error",
      file: filePath,
      position: toOneBasedPosition(node.startPosition),
      detail: "Blank assignment '_ = call(...)' explicitly discards a function return/error.",
    });
    return;
  }

  if (isUnsafePointerNode(node)) {
    out.push({
      category: "unsafe_cast",
      rawKind: "go_unsafe_pointer",
      file: filePath,
      position: toOneBasedPosition(node.startPosition),
      detail: "'unsafe.Pointer' bypasses Go memory and type safety.",
    });
  }
}

export function collectGoEscapeHatches(file: ParsedGoFile): readonly UnifiedEscapeHatchFinding[] {
  const findings: UnifiedEscapeHatchFinding[] = [];

  for (const comment of collectComments(file.tree.rootNode)) {
    if (NOLINT_PATTERN.test(comment.text.trim())) {
      findings.push({
        category: "linter_suppression",
        rawKind: "go_nolint",
        file: file.workspacePath,
        position: toOneBasedPosition(comment.startPosition),
        detail: `Go linter suppression directive: ${comment.text.trim().slice(0, 80)}`,
      });
    }
  }

  walkSyntaxTree(file.tree.rootNode, (node) => {
    scanGoNodeEscapeHatch(file.workspacePath, node, findings);
  });

  findings.sort((left, right) =>
    left.position.line !== right.position.line
      ? left.position.line - right.position.line
      : left.position.column - right.position.column || left.rawKind.localeCompare(right.rawKind),
  );
  return findings;
}
