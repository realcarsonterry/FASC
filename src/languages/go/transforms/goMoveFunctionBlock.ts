import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { RefactoringError } from "../../contracts/public.js";
import type { ParsedGoFile } from "../runtime/goProjectContext.js";
import type { GoTopLevelDecl } from "./goPackageIndex.js";

export interface GoExtractedFunctionBlock {
  readonly lfStartOffset: number;
  readonly lfEndOffset: number;
  readonly lfText: string;
}

export function toLfOffset(content: string, rawOffset: number): number {
  if (!content.includes("\r\n")) return rawOffset;
  let crCount = 0;
  for (let i = 0; i < rawOffset && i < content.length; i += 1) {
    if (content[i] === "\r" && content[i + 1] === "\n") crCount += 1;
  }
  return rawOffset - crCount;
}

function isDisallowedLeadingDirective(commentText: string): boolean {
  const trimmed = commentText.trim();
  return (
    trimmed.startsWith("//go:build") ||
    trimmed.startsWith("// +build") ||
    trimmed.startsWith("//go:")
  );
}

function findDeclChildIndex(root: SyntaxNode, declNode: SyntaxNode): number {
  for (let i = 0; i < root.namedChildCount; i += 1) {
    if (root.namedChild(i)?.id === declNode.id) return i;
  }
  return -1;
}

export function extractGoFunctionBlock(
  sourceFile: ParsedGoFile,
  target: GoTopLevelDecl,
): Result<GoExtractedFunctionBlock, RefactoringError> {
  const root = sourceFile.tree.rootNode;
  const declNode = target.declNode;
  const declChildIndex = findDeclChildIndex(root, declNode);
  if (declChildIndex < 0) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Top-level function '${target.shortName}' could not be located in '${sourceFile.workspacePath}'.`,
      evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath },
    });
  }

  let blockStartNode: SyntaxNode = declNode;
  let expectedNextRow = declNode.startPosition.row;
  for (let i = declChildIndex - 1; i >= 0; i -= 1) {
    const prev = root.namedChild(i);
    if (prev === null || prev.type !== "comment") break;
    if (prev.endPosition.row === expectedNextRow) {
      return err({
        code: "COMMENT_OWNERSHIP_UNCLEAR",
        message: `Inline comment on the same line as function '${target.shortName}' in '${sourceFile.workspacePath}' has unclear ownership.`,
        evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath, position: target.position },
      });
    }
    if (prev.endPosition.row + 1 !== expectedNextRow) break;
    if (isDisallowedLeadingDirective(prev.text)) {
      return err({
        code: "COMMENT_OWNERSHIP_UNCLEAR",
        message: `Function '${target.shortName}' in '${sourceFile.workspacePath}' is directly preceded by directive comment '${prev.text.trim()}'; refusing moveSymbol fail-closed.`,
        evidence: { symbolId: target.symbolId, file: sourceFile.workspacePath, position: target.position },
      });
    }
    const beforePrev = i > 0 ? root.namedChild(i - 1) : null;
    if (beforePrev !== null && beforePrev.type !== "comment" && beforePrev.endPosition.row === prev.startPosition.row) {
      break;
    }
    blockStartNode = prev;
    expectedNextRow = prev.startPosition.row;
  }

  const lfContent = sourceFile.content.replace(/\r\n/g, "\n");
  const rawStart = toLfOffset(sourceFile.content, blockStartNode.startIndex);
  const lfStartOffset = lfContent.lastIndexOf("\n", rawStart - 1) + 1;
  const lfEndOffset = toLfOffset(sourceFile.content, declNode.endIndex);
  return ok({ lfStartOffset, lfEndOffset, lfText: lfContent.slice(lfStartOffset, lfEndOffset) });
}
