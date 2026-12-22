import type { CommentRange, SourceFile, Statement } from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import { getNodePosition } from "./runtimePurityGuards.js";

export interface LocalFileStyle {
  readonly hasBom: boolean;
  readonly eol: "\r\n" | "\n";
  readonly quote: "'" | '"';
  readonly semicolons: boolean;
  readonly indent: string;
  readonly trailingNewline: boolean;
}

export interface OwnedDeclarationRange {
  readonly removeStart: number;
  readonly removeEnd: number;
  readonly declarationText: string;
  readonly commentPrefixLength: number;
}

const FILE_HEADER_HINT_RE =
  /(@license|@file|@fileoverview|@module|spdx-license-identifier|copyright\b|^\s*\/\/\/\s*<reference\b)/i;
const FILE_DIRECTIVE_RE =
  /(@ts-nocheck\b|@ts-check\b|eslint-disable(?!-next-line|-line)\b)/i;
const INLINE_DIRECTIVE_RE =
  /(@ts-ignore\b|@ts-expect-error\b|eslint-disable-next-line\b|eslint-disable-line\b|prettier-ignore\b|istanbul\s+ignore\b|c8\s+ignore\b|v8\s+ignore\b)/i;

function detectQuoteStyle(text: string): "'" | '"' {
  let single = 0;
  let dbl = 0;
  const specRe = /\b(?:from|import)\s+(['"])/g;
  for (const match of text.matchAll(specRe)) {
    if (match[1] === "'") single += 1;
    else dbl += 1;
  }
  return single > dbl ? "'" : '"';
}

function detectSemicolonStyle(text: string): boolean {
  let withSemi = 0;
  let withoutSemi = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (
      trimmed.startsWith("import ") ||
      trimmed.startsWith("export ") ||
      trimmed.startsWith("const ") ||
      trimmed.startsWith("return ")
    ) {
      if (trimmed.endsWith(";")) withSemi += 1;
      else if (!trimmed.endsWith("{") && !trimmed.endsWith(",") && !trimmed.endsWith("(")) {
        withoutSemi += 1;
      }
    }
  }
  if (withSemi === 0 && withoutSemi === 0) return true;
  return withSemi >= withoutSemi;
}

function detectIndentStyle(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("\t")) return "\t";
    const match = /^( +)\S/.exec(line);
    if (match?.[1] !== undefined) {
      const len = match[1].length;
      if (len === 2 || len === 4) return match[1];
    }
  }
  return "  ";
}

export function detectLocalFileStyle(text: string): LocalFileStyle {
  const hasBom = text.startsWith("\uFEFF");
  const clean = hasBom ? text.slice(1) : text;
  const eol: "\r\n" | "\n" = clean.includes("\r\n") ? "\r\n" : "\n";
  return {
    hasBom,
    eol,
    quote: detectQuoteStyle(clean),
    semicolons: detectSemicolonStyle(clean),
    indent: detectIndentStyle(clean),
    trailingNewline: clean.length === 0 ? true : clean.endsWith("\n"),
  };
}

export function restoreFileBomAndEol(
  text: string,
  style: LocalFileStyle,
): string {
  const withoutBom = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const normalized = withoutBom.replace(/\r\n/g, "\n");
  const withEol = style.eol === "\r\n" ? normalized.replace(/\n/g, "\r\n") : normalized;
  const trimmedTrailing =
    !style.trailingNewline && withEol.endsWith(style.eol)
      ? withEol.slice(0, -style.eol.length)
      : withEol;
  return style.hasBom ? `\uFEFF${trimmedTrailing}` : trimmedTrailing;
}

export function formatImportOrExportStatementLine(
  line: string,
  style: LocalFileStyle,
): string {
  let out = line.trimEnd();
  if (style.quote === "'") {
    out = out.replace(/from\s+"([^"]+)"/, "from '$1'");
    out = out.replace(/^import\s+"([^"]+)"/, "import '$1'");
  } else {
    out = out.replace(/from\s+'([^']+)'/, 'from "$1"');
    out = out.replace(/^import\s+'([^']+)'/, 'import "$1"');
  }
  if (!style.semicolons && out.endsWith(";")) {
    out = out.slice(0, -1);
  } else if (style.semicolons && !out.endsWith(";")) {
    out = `${out};`;
  }
  return out;
}

function hasBlankLine(segment: string): boolean {
  return /\r?\n[ \t]*\r?\n/.test(segment);
}

function isJsDocComment(text: string): boolean {
  return text.startsWith("/**") && !text.startsWith("/***");
}

function findPreviousStatementEnd(sourceFile: SourceFile, statement: Statement): number | null {
  const statements = sourceFile.getStatements();
  const idx = statements.indexOf(statement);
  if (idx <= 0) return null;
  const prev = statements[idx - 1];
  return prev !== undefined ? prev.getEnd() : null;
}

function checkLeadingCommentOwnership(
  fullText: string,
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  statement: Statement,
  leadingRanges: readonly CommentRange[],
): Result<number, RefactoringError> {
  const stmtStart = statement.getStart();
  const prevEnd = findPreviousStatementEnd(sourceFile, statement);
  let attachedStart = stmtStart;

  for (let i = leadingRanges.length - 1; i >= 0; i -= 1) {
    const range = leadingRanges[i];
    if (range === undefined) continue;
    const commentText = fullText.slice(range.getPos(), range.getEnd());
    const gapAfter = fullText.slice(range.getEnd(), attachedStart);
    if (hasBlankLine(gapAfter)) break;

    if (FILE_DIRECTIVE_RE.test(commentText) || FILE_HEADER_HINT_RE.test(commentText)) {
      return err({
        code: "COMMENT_OWNERSHIP_UNCLEAR",
        message: `File-level header or directive comment is directly attached to '${sourcePath}' statement without a blank line; separate it before moving.`,
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, statement) },
      });
    }

    if (prevEnd !== null && range.getPos() > prevEnd) {
      const gapBefore = fullText.slice(prevEnd, range.getPos());
      const sameLineAsPrev = !/\r?\n/.test(gapBefore);
      if (sameLineAsPrev) break;
      const directlyAfterPrev = !hasBlankLine(gapBefore);
      if (directlyAfterPrev && !isJsDocComment(commentText) && !INLINE_DIRECTIVE_RE.test(commentText)) {
        return err({
          code: "COMMENT_OWNERSHIP_UNCLEAR",
          message: `Comment above statement in '${sourcePath}' has no blank line separating it from the preceding statement; ownership is unclear.`,
          evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, statement) },
        });
      }
    }
    attachedStart = range.getPos();
  }

  return ok(attachedStart);
}

function checkTrailingInlineDirective(
  fullText: string,
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  statement: Statement,
): RefactoringError | null {
  const trailing = statement.getTrailingCommentRanges();
  for (const range of trailing) {
    const gap = fullText.slice(statement.getEnd(), range.getPos());
    if (/\r?\n/.test(gap)) continue;
    const text = fullText.slice(range.getPos(), range.getEnd());
    if (INLINE_DIRECTIVE_RE.test(text)) {
      return {
        code: "COMMENT_OWNERSHIP_UNCLEAR",
        message: `Statement in '${sourcePath}' carries an inline directive comment whose ownership cannot be safely moved.`,
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, statement) },
      };
    }
  }
  return null;
}

export function extractOwnedDeclarationRange(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly statement: Statement;
}): Result<OwnedDeclarationRange, RefactoringError> {
  const { sourceFile, sourcePath, symbolId, statement } = params;
  const fullText = sourceFile.getFullText();
  const stmtStart = statement.getStart();
  const stmtEnd = statement.getEnd();

  const trailingErr = checkTrailingInlineDirective(fullText, sourceFile, sourcePath, symbolId, statement);
  if (trailingErr !== null) return err(trailingErr);

  const leadingRes = checkLeadingCommentOwnership(
    fullText,
    sourceFile,
    sourcePath,
    symbolId,
    statement,
    statement.getLeadingCommentRanges(),
  );
  if (!leadingRes.ok) return leadingRes;

  const attachedStart = leadingRes.value;
  let removeStart = attachedStart;
  while (removeStart > 0 && (fullText[removeStart - 1] === " " || fullText[removeStart - 1] === "\t")) {
    removeStart -= 1;
  }
  // Never strip BOM at index 0
  if (removeStart === 0 && fullText.startsWith("\uFEFF") && attachedStart > 0) {
    removeStart = 1;
  }

  let removeEnd = stmtEnd;
  while (removeEnd < fullText.length && (fullText[removeEnd] === " " || fullText[removeEnd] === "\t")) {
    removeEnd += 1;
  }
  for (let nl = 0; nl < 2; nl += 1) {
    if (fullText.slice(removeEnd, removeEnd + 2) === "\r\n") removeEnd += 2;
    else if (fullText[removeEnd] === "\n") removeEnd += 1;
  }

  return ok({
    removeStart,
    removeEnd,
    declarationText: fullText.slice(attachedStart, stmtEnd),
    commentPrefixLength: stmtStart - attachedStart,
  });
}
