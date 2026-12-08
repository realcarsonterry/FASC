import type { Node as SyntaxNode, Point as SyntaxPoint } from "web-tree-sitter";

export type { SyntaxNode, SyntaxPoint };

export interface SourcePosition {
  readonly line: number;
  readonly column: number;
}

export interface SyntaxErrorNodeInfo {
  readonly kind: "error" | "missing";
  readonly position: SourcePosition;
  readonly endPosition: SourcePosition;
  readonly nodeType: string;
  readonly snippet: string;
}

export interface EffectiveLineOptions {
  readonly commentNodeTypes?: ReadonlySet<string>;
  readonly stringNodeTypes?: ReadonlySet<string>;
  readonly skipNode?: (node: SyntaxNode) => boolean;
}

const DEFAULT_COMMENT_NODE_TYPES: ReadonlySet<string> = new Set(["comment"]);
const DEFAULT_MAX_SYNTAX_ERRORS = 50;
const MAX_ERROR_SNIPPET_LENGTH = 80;

export function toOneBasedPosition(point: SyntaxPoint): SourcePosition {
  return {
    line: point.row + 1,
    column: point.column + 1,
  };
}

export function isInsideNodeType(node: SyntaxNode, ancestorTypes: ReadonlySet<string>): boolean {
  let current: SyntaxNode | null = node.parent;
  while (current !== null) {
    if (ancestorTypes.has(current.type)) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/**
 * Iterative depth-first traversal using a TreeCursor with deterministic cleanup.
 * Return `false` from `visitor` to skip descending into the current node's children.
 */
export function walkSyntaxTree(
  root: SyntaxNode,
  visitor: (node: SyntaxNode) => boolean | void,
): void {
  const cursor = root.walk();
  let reachedRoot = false;
  try {
    while (!reachedRoot) {
      const shouldDescend = visitor(cursor.currentNode) !== false;
      if (shouldDescend && cursor.gotoFirstChild()) {
        continue;
      }
      if (cursor.gotoNextSibling()) {
        continue;
      }
      let retracing = true;
      while (retracing) {
        if (!cursor.gotoParent()) {
          retracing = false;
          reachedRoot = true;
        } else if (cursor.gotoNextSibling()) {
          retracing = false;
        }
      }
    }
  } finally {
    cursor.delete();
  }
}

export function collectComments(
  root: SyntaxNode,
  commentNodeTypes: ReadonlySet<string> = DEFAULT_COMMENT_NODE_TYPES,
): readonly SyntaxNode[] {
  const comments: SyntaxNode[] = [];
  walkSyntaxTree(root, (node) => {
    if (commentNodeTypes.has(node.type)) {
      comments.push(node);
      return false;
    }
    return true;
  });
  return comments;
}

function addNodeLines(lines: Set<number>, node: SyntaxNode): void {
  if (node.endIndex <= node.startIndex) {
    return;
  }
  const startLine = node.startPosition.row + 1;
  const endLine =
    node.endPosition.column === 0 && node.endPosition.row > node.startPosition.row
      ? node.endPosition.row
      : node.endPosition.row + 1;
  for (let line = startLine; line <= endLine; line += 1) {
    lines.add(line);
  }
}

export function collectEffectiveCodeLineSet(
  root: SyntaxNode,
  options: EffectiveLineOptions = {},
): ReadonlySet<number> {
  const commentTypes = options.commentNodeTypes ?? DEFAULT_COMMENT_NODE_TYPES;
  const stringTypes = options.stringNodeTypes;
  const lines = new Set<number>();

  walkSyntaxTree(root, (node) => {
    if (commentTypes.has(node.type)) {
      return false;
    }
    if (options.skipNode !== undefined && options.skipNode(node)) {
      return false;
    }
    if (stringTypes !== undefined && stringTypes.has(node.type)) {
      addNodeLines(lines, node);
      return false;
    }
    if (node.childCount === 0) {
      if (node.text.trim().length > 0) {
        addNodeLines(lines, node);
      }
      return false;
    }
    return true;
  });

  return lines;
}

export function countEffectiveLines(
  root: SyntaxNode,
  options: EffectiveLineOptions = {},
): number {
  return collectEffectiveCodeLineSet(root, options).size;
}

export function countLinesInRange(
  effectiveLines: ReadonlySet<number>,
  startLine: number,
  endLine: number,
): number {
  let count = 0;
  for (let line = startLine; line <= endLine; line += 1) {
    if (effectiveLines.has(line)) {
      count += 1;
    }
  }
  return count;
}

function sanitizeSnippet(rawText: string): string {
  const collapsed = rawText.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_ERROR_SNIPPET_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_ERROR_SNIPPET_LENGTH - 3)}...`;
}

export function collectSyntaxErrors(
  root: SyntaxNode,
  maxErrors = DEFAULT_MAX_SYNTAX_ERRORS,
): readonly SyntaxErrorNodeInfo[] {
  if (!root.hasError || maxErrors <= 0) {
    return [];
  }

  const errors: SyntaxErrorNodeInfo[] = [];
  walkSyntaxTree(root, (node) => {
    if (errors.length >= maxErrors) {
      return false;
    }
    if (node.isError) {
      errors.push({
        kind: "error",
        position: toOneBasedPosition(node.startPosition),
        endPosition: toOneBasedPosition(node.endPosition),
        nodeType: node.type,
        snippet: sanitizeSnippet(node.text),
      });
      return false;
    }
    if (node.isMissing) {
      errors.push({
        kind: "missing",
        position: toOneBasedPosition(node.startPosition),
        endPosition: toOneBasedPosition(node.endPosition),
        nodeType: node.type,
        snippet: sanitizeSnippet(node.text),
      });
      return false;
    }
    return node.hasError;
  });

  return errors;
}
