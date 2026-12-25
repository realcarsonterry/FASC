import { preserveLineEndings } from "../../../platform/fs/atomicWrite.js";
import { toOneBasedPosition } from "../../../platform/treesitter/index.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import type { ParsedPythonFile } from "../runtime/pythonProjectContext.js";
import type { PythonParsedImport, PythonTopLevelDecl } from "./pythonModuleIndex.js";
import { computePythonImportSpecifier } from "./pythonMoveValidation.js";

const FALLBACK_HINT = "(use verified_patch instead)";

const DIRECTIVE_OR_HEADER_PATTERN =
  /^#(?:\s*!|.*coding[:=]|.*\b(?:ruff|noqa|mypy|pyright|pylint|flake8|isort)\s*:|.*\btype\s*:\s*ignore\b)/i;
const SECTION_DIVIDER_PATTERN = /^#\s*([=\-*#~])\1{2,}/;

export interface ExtractedPythonFunctionBlock {
  readonly startLine: number;
  readonly endLine: number;
  readonly blockText: string;
}

export interface LineRangeEdit {
  readonly startLine: number;
  readonly endLine: number;
  readonly replacementLines: readonly string[];
}

export function normalizePythonSourceToLf(text: string): {
  readonly lfText: string;
  readonly hasBom: boolean;
} {
  const hasBom = text.startsWith("\uFEFF");
  const stripped = hasBom ? text.slice(1) : text;
  return { lfText: stripped.replace(/\r\n/g, "\n"), hasBom };
}

export function restorePythonBomAndLineEndings(lfText: string, originalText: string): string {
  const preserved = preserveLineEndings(lfText, originalText);
  return originalText.startsWith("\uFEFF") && !preserved.startsWith("\uFEFF")
    ? `\uFEFF${preserved}`
    : preserved;
}

export function getNodeEndLine(node: SyntaxNode): number {
  const { row, column } = node.endPosition;
  return column === 0 && row > node.startPosition.row ? row - 1 : row;
}

export function extractMovedFunctionBlock(
  sourceFile: ParsedPythonFile,
  target: PythonTopLevelDecl,
): Result<ExtractedPythonFunctionBlock, RefactoringError> {
  const { lfText } = normalizePythonSourceToLf(sourceFile.sourceText);
  const lines = lfText.split("\n");
  const defStartLine = target.statementNode.startPosition.row;
  const defEndLine = getNodeEndLine(target.statementNode);

  let blockStart = defStartLine;
  while (blockStart > 0) {
    const prev = lines[blockStart - 1] ?? "";
    const trimmed = prev.trim();
    if (!trimmed.startsWith("#")) break;
    if (DIRECTIVE_OR_HEADER_PATTERN.test(trimmed) || SECTION_DIVIDER_PATTERN.test(trimmed)) {
      return err({
        code: "COMMENT_OWNERSHIP_UNCLEAR",
        message: `Leading directive or banner comment above '${target.shortName}' in '${sourceFile.workspacePath}' has unclear ownership ${FALLBACK_HINT}.`,
        evidence: {
          symbolId: target.symbolId,
          file: sourceFile.workspacePath,
          position: { line: blockStart, column: 1 },
        },
      });
    }
    blockStart -= 1;
  }

  if (blockStart < defStartLine && blockStart > 0) {
    const aboveComments = (lines[blockStart - 1] ?? "").trim();
    if (aboveComments.length > 0) {
      return err({
        code: "COMMENT_OWNERSHIP_UNCLEAR",
        message: `Comment block above '${target.shortName}' in '${sourceFile.workspacePath}' is directly adjacent to the preceding statement with unclear ownership ${FALLBACK_HINT}.`,
        evidence: {
          symbolId: target.symbolId,
          file: sourceFile.workspacePath,
          position: { line: blockStart + 1, column: 1 },
        },
      });
    }
  }

  return ok({
    startLine: blockStart,
    endLine: defEndLine,
    blockText: lines.slice(blockStart, defEndLine + 1).join("\n"),
  });
}

function findDunderAllAssignment(root: SyntaxNode): SyntaxNode | null {
  for (const child of root.namedChildren) {
    if (child?.type !== "expression_statement") continue;
    const assign = child.firstNamedChild;
    if (assign?.type === "assignment" && assign.childForFieldName("left")?.text === "__all__") {
      return assign;
    }
  }
  return null;
}

function formatDunderAllLiteral(params: {
  readonly rightNode: SyntaxNode;
  readonly values: readonly string[];
  readonly quote: string;
  readonly isMultiline: boolean;
  readonly itemIndent: string;
}): string {
  const { rightNode, values, quote, isMultiline, itemIndent } = params;
  const open = rightNode.type === "tuple" ? "(" : "[";
  const close = rightNode.type === "tuple" ? ")" : "]";
  if (values.length === 0) return `${open}${close}`;

  const quoted = values.map((v) => `${quote}${v}${quote}`);
  if (isMultiline) {
    const body = quoted.map((item) => `${itemIndent}${item},`).join("\n");
    return `${open}\n${body}\n${close}`;
  }
  if (rightNode.type === "tuple" && quoted.length === 1) {
    return `(${quoted[0]!},)`;
  }
  return `${open}${quoted.join(", ")}${close}`;
}

function detectDunderAllStyle(params: {
  readonly lfText: string;
  readonly assign: SyntaxNode;
  readonly stringNodes: readonly SyntaxNode[];
}): { readonly quote: string; readonly isMultiline: boolean; readonly itemIndent: string; readonly stmtIndent: string } {
  const { lfText, assign, stringNodes } = params;
  const firstQuote = stringNodes[0]?.text[0];
  const quote = firstQuote === "'" || firstQuote === '"' ? firstQuote : '"';
  const startLine = assign.startPosition.row;
  const endLine = getNodeEndLine(assign);
  const lines = lfText.split("\n");
  const firstItemLine = stringNodes[0]?.startPosition.row;
  const itemIndent =
    firstItemLine !== undefined && firstItemLine > startLine
      ? ((lines[firstItemLine] ?? "").match(/^(\s*)/)?.[1] ?? "    ")
      : "    ";
  const stmtIndent = (lines[startLine] ?? "").match(/^(\s*)/)?.[1] ?? "";
  return { quote, isMultiline: endLine > startLine, itemIndent, stmtIndent };
}

export function buildStaticDunderAllEdit(params: {
  readonly file: WorkspacePath;
  readonly symbolId: string;
  readonly lfText: string;
  readonly root: SyntaxNode;
  readonly mode: "add" | "remove";
  readonly symbolName: string;
}): Result<LineRangeEdit | null, RefactoringError> {
  const { file, symbolId, lfText, root, mode, symbolName } = params;
  const assign = findDunderAllAssignment(root);
  const right = assign?.childForFieldName("right") ?? null;
  if (assign === null || right === null || (right.type !== "list" && right.type !== "tuple")) {
    return ok(null);
  }
  if (right.namedChildren.some((c) => c?.type === "comment")) {
    return err({
      code: "COMMENT_OWNERSHIP_UNCLEAR",
      message: `Static __all__ in '${file}' contains inline comments that cannot be safely rewritten ${FALLBACK_HINT}.`,
      evidence: { symbolId, file, position: toOneBasedPosition(right.startPosition) },
    });
  }

  const stringNodes = right.namedChildren.filter((c): c is SyntaxNode => c !== null && c.type === "string");
  const currentValues = stringNodes.map((n) => n.text.slice(1, -1));
  const hasSymbol = currentValues.includes(symbolName);
  if ((mode === "remove" && !hasSymbol) || (mode === "add" && hasSymbol)) return ok(null);

  const nextValues =
    mode === "remove"
      ? currentValues.filter((v) => v !== symbolName)
      : [...currentValues, symbolName];
  const style = detectDunderAllStyle({ lfText, assign, stringNodes });
  const formattedRight = formatDunderAllLiteral({
    rightNode: right,
    values: nextValues,
    quote: style.quote,
    isMultiline: style.isMultiline,
    itemIndent: style.itemIndent,
  });
  const rendered = `${style.stmtIndent}__all__ = ${formattedRight}`;
  return ok({
    startLine: assign.startPosition.row,
    endLine: getNodeEndLine(assign),
    replacementLines: rendered.split("\n"),
  });
}

function formatFromImportItemText(imp: PythonParsedImport): string {
  if (imp.isAliased && imp.localName !== null && imp.origName !== null) {
    return `${imp.origName} as ${imp.localName}`;
  }
  return imp.origName ?? imp.localName ?? "";
}

function resolveMigratedFromSpecifier(
  imp: PythonParsedImport,
  targetFile: WorkspacePath,
  targetDottedModule: string,
): string {
  const preferRelative = imp.rawSpecifier.startsWith(".");
  if (imp.kind === "from_submodule") {
    const parentMod = (imp.dottedModule ?? "").split(".").slice(0, -1).join(".");
    return parentMod.length > 0
      ? computePythonImportSpecifier({
          fromFile: targetFile,
          fromDottedModule: targetDottedModule,
          targetDottedModule: parentMod,
          preferRelative,
        })
      : imp.rawSpecifier;
  }
  if (preferRelative && imp.dottedModule !== null) {
    return computePythonImportSpecifier({
      fromFile: targetFile,
      fromDottedModule: targetDottedModule,
      targetDottedModule: imp.dottedModule,
      preferRelative: true,
    });
  }
  return imp.rawSpecifier;
}

export function formatMigratedPythonImport(params: {
  readonly imp: PythonParsedImport;
  readonly targetFile: WorkspacePath;
  readonly targetDottedModule: string;
}): string {
  const { imp, targetFile, targetDottedModule } = params;
  if (imp.kind === "module_import") {
    const modSpec = imp.dottedModule ?? imp.rawSpecifier;
    return imp.isAliased && imp.localName !== null ? `import ${modSpec} as ${imp.localName}` : `import ${modSpec}`;
  }
  const spec = resolveMigratedFromSpecifier(imp, targetFile, targetDottedModule);
  return `from ${spec} import ${formatFromImportItemText(imp)}`;
}

function getStmtIndentation(lines: readonly string[], startLine: number): string {
  return (lines[startLine] ?? "").match(/^(\s*)/)?.[1] ?? "";
}

function stmtContainsComment(stmtNode: SyntaxNode): boolean {
  for (const child of stmtNode.namedChildren) {
    if (child?.type === "comment") return true;
  }
  return false;
}

export function buildImportRemovalOrSplitEdit(params: {
  readonly file: WorkspacePath;
  readonly symbolId: string;
  readonly lfText: string;
  readonly stmtNode: SyntaxNode;
  readonly removeItemIds: ReadonlySet<number>;
  readonly appendLinesAfter?: readonly string[];
}): Result<LineRangeEdit, RefactoringError> {
  const { file, symbolId, lfText, stmtNode, removeItemIds, appendLinesAfter } = params;
  const lines = lfText.split("\n");
  const startLine = stmtNode.startPosition.row;
  const endLine = getNodeEndLine(stmtNode);
  const indent = getStmtIndentation(lines, startLine);
  const items = stmtNode.childrenForFieldName("name").filter((n): n is SyntaxNode => n !== null);
  const remaining = items.filter((n) => !removeItemIds.has(n.id));

  if (remaining.length === 0) {
    return ok({
      startLine,
      endLine,
      replacementLines: appendLinesAfter ?? [],
    });
  }

  if (stmtContainsComment(stmtNode)) {
    return err({
      code: "COMMENT_OWNERSHIP_UNCLEAR",
      message: `Import statement in '${file}' contains inline comments and cannot be safely split ${FALLBACK_HINT}.`,
      evidence: { symbolId, file, position: toOneBasedPosition(stmtNode.startPosition) },
    });
  }

  const isMultiline = endLine > startLine;
  const itemTexts = remaining.map((n) => n.text.trim());
  let renderedStmt: string[];
  if (stmtNode.type === "import_statement") {
    renderedStmt = [`${indent}import ${itemTexts.join(", ")}`];
  } else {
    const modText = stmtNode.childForFieldName("module_name")?.text.trim() ?? "";
    if (isMultiline) {
      renderedStmt = [
        `${indent}from ${modText} import (`,
        ...itemTexts.map((t) => `${indent}    ${t},`),
        `${indent})`,
      ];
    } else {
      renderedStmt = [`${indent}from ${modText} import ${itemTexts.join(", ")}`];
    }
  }

  return ok({
    startLine,
    endLine,
    replacementLines: [...renderedStmt, ...(appendLinesAfter ?? [])],
  });
}

function isModuleDocstringStatement(node: SyntaxNode): boolean {
  return node.type === "expression_statement" && node.firstNamedChild?.type === "string";
}

export function findTopLevelImportInsertionLine(root: SyntaxNode, lfText: string): number {
  const lines = lfText.split("\n");
  let lastImportEndLine = -1;
  let afterDocstringLine = 0;

  for (const child of root.namedChildren) {
    if (child === null || child.type === "comment") continue;
    if (lastImportEndLine === -1 && afterDocstringLine === 0 && isModuleDocstringStatement(child)) {
      afterDocstringLine = getNodeEndLine(child) + 1;
      continue;
    }
    if (
      child.type === "import_statement" ||
      child.type === "import_from_statement" ||
      child.type === "future_import_statement"
    ) {
      lastImportEndLine = getNodeEndLine(child);
      continue;
    }
    break;
  }

  if (lastImportEndLine >= 0) return lastImportEndLine + 1;
  if (afterDocstringLine > 0) return afterDocstringLine;

  let headerLine = 0;
  while (headerLine < lines.length && (lines[headerLine] ?? "").trim().startsWith("#")) {
    headerLine += 1;
  }
  return headerLine;
}

export function applyLineRangeEdits(
  lfText: string,
  edits: readonly LineRangeEdit[],
): string {
  const lines = lfText.split("\n");
  const sorted = [...edits].sort((a, b) => b.startLine - a.startLine);
  for (const edit of sorted) {
    lines.splice(edit.startLine, edit.endLine - edit.startLine + 1, ...edit.replacementLines);
  }
  return lines.join("\n");
}
