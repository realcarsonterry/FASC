import { preserveLineEndings } from "../../../platform/fs/atomicWrite.js";
import type { SyntaxNode } from "../../../platform/treesitter/index.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { RefactoringError } from "../../contracts/public.js";
import type { ParsedGoFile } from "../runtime/goProjectContext.js";
import { toLfOffset } from "./goMoveFunctionBlock.js";
import type { GoExtractedFunctionBlock } from "./goMoveFunctionBlock.js";
import type { GoParsedImportSpec } from "./goPackageIndex.js";

interface TextReplacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function isStdlibImportPath(importPath: string): boolean {
  const firstSegment = importPath.split("/")[0] ?? "";
  return !firstSegment.includes(".");
}

function compareImportSpecs(left: GoParsedImportSpec, right: GoParsedImportSpec): number {
  const leftStd = isStdlibImportPath(left.importPath) ? 0 : 1;
  const rightStd = isStdlibImportPath(right.importPath) ? 0 : 1;
  if (leftStd !== rightStd) return leftStd - rightStd;
  if (left.importPath !== right.importPath) {
    return left.importPath < right.importPath ? -1 : 1;
  }
  const leftAlias = left.alias ?? "";
  const rightAlias = right.alias ?? "";
  return leftAlias < rightAlias ? -1 : leftAlias > rightAlias ? 1 : 0;
}

function formatImportSpecText(spec: GoParsedImportSpec): string {
  return spec.alias !== null ? `${spec.alias} "${spec.importPath}"` : `"${spec.importPath}"`;
}

function formatImportDeclarationBlock(specs: readonly GoParsedImportSpec[]): string {
  const sorted = [...specs].sort(compareImportSpecs);
  if (sorted.length === 0) return "";
  if (sorted.length === 1) {
    return `import ${formatImportSpecText(sorted[0]!)}`;
  }
  const stdlib = sorted.filter((spec) => isStdlibImportPath(spec.importPath));
  const external = sorted.filter((spec) => !isStdlibImportPath(spec.importPath));
  const lines: string[] = ["import ("];
  for (const spec of stdlib) lines.push(`\t${formatImportSpecText(spec)}`);
  if (stdlib.length > 0 && external.length > 0) lines.push("");
  for (const spec of external) lines.push(`\t${formatImportSpecText(spec)}`);
  lines.push(")");
  return lines.join("\n");
}

function findEnclosingImportDecl(specNode: SyntaxNode): SyntaxNode | null {
  let curr: SyntaxNode | null = specNode.parent;
  while (curr !== null) {
    if (curr.type === "import_declaration") return curr;
    curr = curr.parent;
  }
  return null;
}

function expandLineDeletionRange(
  lfContent: string,
  startOffset: number,
  endOffset: number,
): TextReplacement {
  const lineStart = lfContent.lastIndexOf("\n", startOffset - 1) + 1;
  const nextNewline = lfContent.indexOf("\n", endOffset);
  let deleteEnd = nextNewline >= 0 ? nextNewline + 1 : lfContent.length;
  // Collapse a single trailing blank line left behind after removing a whole block
  if (lfContent[deleteEnd] === "\n") {
    deleteEnd += 1;
  }
  return { start: lineStart, end: deleteEnd, text: "" };
}

function expandSpecLineDeletionRange(
  lfContent: string,
  startOffset: number,
  endOffset: number,
): TextReplacement {
  const lineStart = lfContent.lastIndexOf("\n", startOffset - 1) + 1;
  const nextNewline = lfContent.indexOf("\n", endOffset);
  const deleteEnd = nextNewline >= 0 ? nextNewline + 1 : lfContent.length;
  return { start: lineStart, end: deleteEnd, text: "" };
}

function collectUnusedImportDeletions(
  sourceFile: ParsedGoFile,
  lfContent: string,
  allSourceImports: readonly GoParsedImportSpec[],
  unusedImports: readonly GoParsedImportSpec[],
  symbolId: string,
): Result<readonly TextReplacement[], RefactoringError> {
  if (unusedImports.length === 0) return ok([]);

  const unusedIds = new Set(unusedImports.map((spec) => spec.node.id));
  const specsByDecl = new Map<number, { readonly decl: SyntaxNode; readonly specs: GoParsedImportSpec[] }>();

  for (const spec of allSourceImports) {
    const decl = findEnclosingImportDecl(spec.node);
    if (decl === null) continue;
    const entry = specsByDecl.get(decl.id) ?? { decl, specs: [] };
    entry.specs.push(spec);
    specsByDecl.set(decl.id, entry);
  }

  const deletions: TextReplacement[] = [];
  for (const { decl, specs } of specsByDecl.values()) {
    const removed = specs.filter((spec) => unusedIds.has(spec.node.id));
    if (removed.length === 0) continue;

    if (removed.length === specs.length) {
      const start = toLfOffset(sourceFile.content, decl.startIndex);
      const end = toLfOffset(sourceFile.content, decl.endIndex);
      deletions.push(expandLineDeletionRange(lfContent, start, end));
      continue;
    }

    const keptRows = new Set(
      specs.filter((spec) => !unusedIds.has(spec.node.id)).map((spec) => spec.node.startPosition.row),
    );
    for (const spec of removed) {
      if (keptRows.has(spec.node.startPosition.row)) {
        return err({
          code: "COMMENT_OWNERSHIP_UNCLEAR",
          message: `Multiple import specs share line ${String(spec.node.startPosition.row + 1)} in '${sourceFile.workspacePath}'; refusing import cleanup fail-closed.`,
          evidence: { symbolId, file: sourceFile.workspacePath },
        });
      }
      const start = toLfOffset(sourceFile.content, spec.node.startIndex);
      const end = toLfOffset(sourceFile.content, spec.node.endIndex);
      deletions.push(expandSpecLineDeletionRange(lfContent, start, end));
    }
  }

  return ok(deletions);
}

function applyReplacements(lfContent: string, replacements: readonly TextReplacement[]): string {
  const sorted = [...replacements].sort((left, right) => right.start - left.start);
  let out = lfContent;
  for (const rep of sorted) {
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
  }
  return out.replace(/\n{3,}/g, "\n\n");
}

export function rewriteGoSourceFileForMove(params: {
  readonly sourceFile: ParsedGoFile;
  readonly funcBlock: GoExtractedFunctionBlock;
  readonly allSourceImports: readonly GoParsedImportSpec[];
  readonly unusedImports: readonly GoParsedImportSpec[];
  readonly symbolId: string;
}): Result<string, RefactoringError> {
  const { sourceFile, funcBlock, allSourceImports, unusedImports, symbolId } = params;
  const lfContent = sourceFile.content.replace(/\r\n/g, "\n");
  const importDeletionsRes = collectUnusedImportDeletions(
    sourceFile,
    lfContent,
    allSourceImports,
    unusedImports,
    symbolId,
  );
  if (!importDeletionsRes.ok) return importDeletionsRes;

  const funcDeletion = expandLineDeletionRange(lfContent, funcBlock.lfStartOffset, funcBlock.lfEndOffset);
  const updatedLf = applyReplacements(lfContent, [...importDeletionsRes.value, funcDeletion]);
  const ensuredTrailingNewline = updatedLf.endsWith("\n") ? updatedLf : `${updatedLf}\n`;
  return ok(preserveLineEndings(ensuredTrailingNewline, sourceFile.content));
}

function findTopLevelNodesByType(root: SyntaxNode, typeName: string): readonly SyntaxNode[] {
  const found: SyntaxNode[] = [];
  for (let i = 0; i < root.namedChildCount; i += 1) {
    const ch = root.namedChild(i);
    if (ch !== null && ch.type === typeName) found.push(ch);
  }
  return found;
}

function findImportSpecList(importDecl: SyntaxNode): SyntaxNode | null {
  for (let i = 0; i < importDecl.namedChildCount; i += 1) {
    const ch = importDecl.namedChild(i);
    if (ch !== null && ch.type === "import_spec_list") return ch;
  }
  return null;
}

function hasInnerComment(node: SyntaxNode): boolean {
  for (let i = 0; i < node.namedChildCount; i += 1) {
    if (node.namedChild(i)?.type === "comment") return true;
  }
  return false;
}

function buildTargetImportEdit(
  targetFile: ParsedGoFile,
  lfContent: string,
  importsToAdd: readonly GoParsedImportSpec[],
): TextReplacement | null {
  if (importsToAdd.length === 0) return null;
  const sortedNew = [...importsToAdd].sort(compareImportSpecs);
  const root = targetFile.tree.rootNode;
  const importDecls = findTopLevelNodesByType(root, "import_declaration");

  // Prefer appending into the last parenthesized `import ( ... )` block
  for (let i = importDecls.length - 1; i >= 0; i -= 1) {
    const decl = importDecls[i]!;
    const specList = findImportSpecList(decl);
    if (specList === null) continue;
    const closeParenOffset = toLfOffset(targetFile.content, specList.endIndex - 1);
    const needsLeadingNewline = closeParenOffset > 0 && lfContent[closeParenOffset - 1] !== "\n";
    const insertedLines = sortedNew.map((spec) => `\t${formatImportSpecText(spec)}\n`).join("");
    return {
      start: closeParenOffset,
      end: closeParenOffset,
      text: `${needsLeadingNewline ? "\n" : ""}${insertedLines}`,
    };
  }

  // Otherwise if there is a clean single `import "..."`, convert it to a parenthesized block
  const lastDecl = importDecls[importDecls.length - 1];
  if (lastDecl !== undefined) {
    const singleSpec = lastDecl.namedChild(0);
    if (singleSpec !== null && singleSpec.type === "import_spec" && !hasInnerComment(lastDecl)) {
      const start = toLfOffset(targetFile.content, lastDecl.startIndex);
      const end = toLfOffset(targetFile.content, lastDecl.endIndex);
      const existingSpecText = lfContent.slice(
        toLfOffset(targetFile.content, singleSpec.startIndex),
        toLfOffset(targetFile.content, singleSpec.endIndex),
      );
      const lines = [
        "import (",
        `\t${existingSpecText}`,
        ...sortedNew.map((spec) => `\t${formatImportSpecText(spec)}`),
        ")",
      ];
      return { start, end, text: lines.join("\n") };
    }
    const afterDeclEnd = toLfOffset(targetFile.content, lastDecl.endIndex);
    const nextNl = lfContent.indexOf("\n", afterDeclEnd);
    const insertAt = nextNl >= 0 ? nextNl + 1 : lfContent.length;
    return { start: insertAt, end: insertAt, text: `\n${formatImportDeclarationBlock(sortedNew)}\n` };
  }

  // No import declarations yet: insert strictly after `package <name>` line so //go:build & doc comments stay untouched
  const pkgClause = findTopLevelNodesByType(root, "package_clause")[0];
  if (pkgClause === undefined) return null;
  const pkgEnd = toLfOffset(targetFile.content, pkgClause.endIndex);
  const pkgLineEnd = lfContent.indexOf("\n", pkgEnd);
  const insertPos = pkgLineEnd >= 0 ? pkgLineEnd : lfContent.length;
  return {
    start: insertPos,
    end: insertPos,
    text: `\n\n${formatImportDeclarationBlock(sortedNew)}`,
  };
}

export function rewriteGoTargetFileForMove(params: {
  readonly sourceFile: ParsedGoFile;
  readonly targetFile: ParsedGoFile | undefined;
  readonly funcBlock: GoExtractedFunctionBlock;
  readonly importsToAdd: readonly GoParsedImportSpec[];
}): string {
  const { sourceFile, targetFile, funcBlock, importsToAdd } = params;
  if (targetFile === undefined) {
    const sections: string[] = [`package ${sourceFile.packageName}`];
    const importBlock = formatImportDeclarationBlock(importsToAdd);
    if (importBlock.length > 0) sections.push(importBlock);
    sections.push(funcBlock.lfText);
    const createdLf = `${sections.join("\n\n")}\n`;
    return preserveLineEndings(createdLf, sourceFile.content);
  }

  const lfContent = targetFile.content.replace(/\r\n/g, "\n");
  const importEdit = buildTargetImportEdit(targetFile, lfContent, importsToAdd);
  const withImports = importEdit !== null ? applyReplacements(lfContent, [importEdit]) : lfContent;
  const trimmedRight = withImports.replace(/\n+$/, "");
  const appendedLf = `${trimmedRight}\n\n${funcBlock.lfText}\n`;
  return preserveLineEndings(appendedLf, targetFile.content);
}
