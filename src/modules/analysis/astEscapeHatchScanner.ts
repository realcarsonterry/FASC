import { Node, SyntaxKind, ts } from "ts-morph";
import type { CatchClause, SourceFile } from "ts-morph";
import { compareWorkspacePaths } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { EscapeHatchFinding, EscapeHatchKind } from "./domain/fitnessTypes.js";
import type { SourcePosition } from "./domain/types.js";

const COMMENT_DIRECTIVES: readonly {
  readonly kind: EscapeHatchKind;
  readonly pattern: RegExp;
  readonly detail: string;
}[] = [
  {
    kind: "ts_ignore",
    pattern: /@ts-ignore\b/,
    detail: "TypeScript suppression directive '@ts-ignore' bypasses typechecking.",
  },
  {
    kind: "ts_nocheck",
    pattern: /@ts-nocheck\b/,
    detail: "TypeScript file-level directive '@ts-nocheck' disables typechecking.",
  },
  {
    kind: "ts_expect_error",
    pattern: /@ts-expect-error\b/,
    detail: "TypeScript suppression directive '@ts-expect-error' suppresses compiler diagnostics.",
  },
  {
    kind: "eslint_disable",
    pattern: /\beslint-disable(?:-next-line|-line)?\b/,
    detail: "Lint suppression directive 'eslint-disable' weakens static quality enforcement.",
  },
];

function positionAtOffset(sourceFile: SourceFile, offset: number): SourcePosition {
  const { line, column } = sourceFile.getLineAndColumnAtPos(offset);
  return { line, column };
}

function unwrapParens(node: Node): Node {
  let current = node;
  while (Node.isParenthesizedExpression(current)) {
    current = current.getExpression();
  }
  return current;
}

function isCastToUnknown(node: Node): boolean {
  const unwrapped = unwrapParens(node);
  if (Node.isAsExpression(unwrapped) || Node.isTypeAssertion(unwrapped)) {
    const typeNode = unwrapped.getTypeNode();
    return typeNode !== undefined && typeNode.getKind() === SyntaxKind.UnknownKeyword;
  }
  return false;
}

function isDoubleCastViaUnknown(node: Node): boolean {
  if (Node.isAsExpression(node) || Node.isTypeAssertion(node)) {
    return isCastToUnknown(node.getExpression());
  }
  return false;
}

function hasCommentInTriviaSlice(
  triviaSlice: string,
  languageVariant: ts.LanguageVariant,
): boolean {
  if (triviaSlice.length === 0) {
    return false;
  }
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, languageVariant, triviaSlice);
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      return true;
    }
    token = scanner.scan();
  }
  return false;
}

function isUnexplainedEmptyCatch(catchClause: CatchClause, sourceFile: SourceFile): boolean {
  const block = catchClause.getBlock();
  if (block.getStatements().length > 0) {
    return false;
  }
  const innerStart = block.getStart() + 1;
  const innerEnd = block.getEnd() - 1;
  if (innerEnd <= innerStart) {
    return true;
  }
  const innerText = sourceFile.getFullText().slice(innerStart, innerEnd);
  return !hasCommentInTriviaSlice(innerText, sourceFile.compilerNode.languageVariant);
}

function inspectTriviaComments(
  file: WorkspacePath,
  sourceFile: SourceFile,
  triviaStart: number,
  triviaEnd: number,
  findings: EscapeHatchFinding[],
): void {
  if (triviaEnd <= triviaStart) {
    return;
  }
  const slice = sourceFile.getFullText().slice(triviaStart, triviaEnd);
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    sourceFile.compilerNode.languageVariant,
    slice,
  );
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      const commentText = scanner.getTokenText();
      const commentOffset = triviaStart + scanner.getTokenPos();
      for (const directive of COMMENT_DIRECTIVES) {
        if (directive.pattern.test(commentText)) {
          findings.push({
            kind: directive.kind,
            file,
            position: positionAtOffset(sourceFile, commentOffset),
            detail: directive.detail,
          });
        }
      }
    }
    token = scanner.scan();
  }
}

function scanLexicalCommentTrivia(
  file: WorkspacePath,
  sourceFile: SourceFile,
  findings: EscapeHatchFinding[],
): void {
  const compilerSf = sourceFile.compilerNode;
  const seenTriviaRanges = new Set<number>();

  const visitTokenTree = (node: ts.Node): void => {
    const children = node.getChildren(compilerSf);
    if (children.length === 0) {
      const tokenStart = node.getStart(compilerSf);
      if (tokenStart > node.pos && !seenTriviaRanges.has(node.pos)) {
        seenTriviaRanges.add(node.pos);
        inspectTriviaComments(file, sourceFile, node.pos, tokenStart, findings);
      }
      return;
    }
    for (const child of children) {
      visitTokenTree(child);
    }
  };

  visitTokenTree(compilerSf);
}

function compareEscapeHatches(left: EscapeHatchFinding, right: EscapeHatchFinding): number {
  const fileCmp = compareWorkspacePaths(left.file, right.file);
  if (fileCmp !== 0) {
    return fileCmp;
  }
  if (left.position.line !== right.position.line) {
    return left.position.line - right.position.line;
  }
  if (left.position.column !== right.position.column) {
    return left.position.column - right.position.column;
  }
  return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0;
}

export function scanExplicitAnyPositions(sourceFile: SourceFile): readonly SourcePosition[] {
  const positions: SourcePosition[] = [];
  sourceFile.forEachDescendant((node) => {
    if (node.getKind() === SyntaxKind.AnyKeyword) {
      positions.push(positionAtOffset(sourceFile, node.getStart()));
    }
  });
  return positions;
}

export function scanSourceFileEscapeHatches(
  file: WorkspacePath,
  sourceFile: SourceFile,
): readonly EscapeHatchFinding[] {
  const findings: EscapeHatchFinding[] = [];

  for (const position of scanExplicitAnyPositions(sourceFile)) {
    findings.push({
      kind: "explicit_any",
      file,
      position,
      detail: "Explicit 'any' type annotation weakens static type verification.",
    });
  }

  sourceFile.forEachDescendant((node) => {
    if (isDoubleCastViaUnknown(node)) {
      findings.push({
        kind: "double_cast_unknown",
        file,
        position: positionAtOffset(sourceFile, node.getStart()),
        detail: "Double type assertion via 'unknown' bypasses TypeScript assignability checks.",
      });
      return;
    }
    if (Node.isCatchClause(node) && isUnexplainedEmptyCatch(node, sourceFile)) {
      findings.push({
        kind: "empty_catch",
        file,
        position: positionAtOffset(sourceFile, node.getStart()),
        detail: "Empty catch block without explanatory comment silently swallows errors.",
      });
    }
  });

  scanLexicalCommentTrivia(file, sourceFile, findings);
  findings.sort(compareEscapeHatches);
  return findings;
}
