import type { SourceFile, Statement } from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import { getNodePosition } from "./runtimePurityGuards.js";

const INLINE_DIRECTIVE_RE =
  /(@ts-ignore\b|@ts-expect-error\b|eslint-disable-next-line\b|eslint-disable-line\b|prettier-ignore\b|istanbul\s+ignore\b|c8\s+ignore\b|v8\s+ignore\b)/i;

function hasBlankLine(segment: string): boolean {
  return /\r?\n[ \t]*\r?\n/.test(segment);
}

function resolveLeadingCommentStart(params: {
  readonly fullText: string;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly firstStmt: Statement;
  readonly prevEnd: number | null;
}): Result<number, RefactoringError> {
  const { fullText, sourceFile, sourcePath, symbolId, firstStmt, prevEnd } = params;
  let attachedStart = firstStmt.getStart();
  const leading = firstStmt.getLeadingCommentRanges();
  for (let i = leading.length - 1; i >= 0; i -= 1) {
    const range = leading[i];
    if (range === undefined) continue;
    if (hasBlankLine(fullText.slice(range.getEnd(), attachedStart))) break;
    const commentText = fullText.slice(range.getPos(), range.getEnd());
    if (prevEnd !== null && range.getPos() > prevEnd) {
      const gapBefore = fullText.slice(prevEnd, range.getPos());
      if (!/\r?\n/.test(gapBefore)) break;
      if (!hasBlankLine(gapBefore) && !INLINE_DIRECTIVE_RE.test(commentText)) {
        return err({
          code: "COMMENT_OWNERSHIP_UNCLEAR",
          message: `Comment above extracted slice in '${sourcePath}' has no blank line separating it from the preceding statement.`,
          evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, firstStmt) },
        });
      }
    }
    attachedStart = range.getPos();
  }
  return ok(attachedStart);
}

function resolveTrailingCommentEnd(params: {
  readonly fullText: string;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly lastStmt: Statement;
}): Result<number, RefactoringError> {
  const { fullText, sourceFile, sourcePath, symbolId, lastStmt } = params;
  let replaceEnd = lastStmt.getEnd();
  for (const range of lastStmt.getTrailingCommentRanges()) {
    const gap = fullText.slice(lastStmt.getEnd(), range.getPos());
    if (/\r?\n/.test(gap)) continue;
    const text = fullText.slice(range.getPos(), range.getEnd());
    if (INLINE_DIRECTIVE_RE.test(text)) {
      return err({
        code: "COMMENT_OWNERSHIP_UNCLEAR",
        message: "Extracted slice ends with an inline directive comment whose ownership is ambiguous.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, lastStmt) },
      });
    }
    replaceEnd = range.getEnd();
  }
  return ok(replaceEnd);
}

export function resolveSliceTextAndCommentOwnership(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly bodyStatements: readonly Statement[];
  readonly startIndex: number;
  readonly endIndex: number;
}): Result<
  {
    readonly replaceStart: number;
    readonly replaceEnd: number;
    readonly extractedRawText: string;
    readonly callSiteIndent: string;
  },
  RefactoringError
> {
  const { sourceFile, sourcePath, symbolId, bodyStatements, startIndex, endIndex } = params;
  const fullText = sourceFile.getFullText();
  const firstStmt = bodyStatements[startIndex]!;
  const lastStmt = bodyStatements[endIndex]!;
  const prevEnd = startIndex > 0 ? bodyStatements[startIndex - 1]!.getEnd() : null;

  const attachedStartRes = resolveLeadingCommentStart({
    fullText,
    sourceFile,
    sourcePath,
    symbolId,
    firstStmt,
    prevEnd,
  });
  if (!attachedStartRes.ok) return attachedStartRes;
  const attachedStart = attachedStartRes.value;

  const endRes = resolveTrailingCommentEnd({ fullText, sourceFile, sourcePath, symbolId, lastStmt });
  if (!endRes.ok) return endRes;

  let lineStart = attachedStart;
  while (lineStart > 0 && fullText[lineStart - 1] !== "\n" && fullText[lineStart - 1] !== "\r") {
    lineStart -= 1;
  }
  const indentMatch = /^[ \t]*/.exec(fullText.slice(lineStart, attachedStart));
  return ok({
    replaceStart: lineStart,
    replaceEnd: endRes.value,
    extractedRawText: fullText.slice(lineStart, endRes.value),
    callSiteIndent: indentMatch?.[0] ?? "",
  });
}
