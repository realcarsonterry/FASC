import { Node, SyntaxKind } from "ts-morph";
import type { SourceFile } from "ts-morph";
import type {
  FindRawReferencesInput,
  LanguagePortError,
  ListRawSymbolsInput,
  RawReferenceKind,
  RawSymbolReferenceLocation,
  RawSymbolReferencesResult,
  RawSymbolSummary,
} from "../../contracts/public.js";
import type { LanguageId } from "../../../shared/languageId.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import {
  extractFileSymbols,
  extractProjectSymbols,
  resolveSymbolDeclaration,
} from "../runtime/symbolRegistry.js";
import type { IndexedTsSymbol } from "../runtime/symbolRegistry.js";

const MAX_PREVIEW_LENGTH = 120;

const IMPORT_ANCESTOR_KINDS = new Set<SyntaxKind>([
  SyntaxKind.ImportDeclaration,
  SyntaxKind.ImportClause,
  SyntaxKind.ImportSpecifier,
  SyntaxKind.NamespaceImport,
  SyntaxKind.ImportEqualsDeclaration,
]);

const EXPORT_ANCESTOR_KINDS = new Set<SyntaxKind>([
  SyntaxKind.ExportDeclaration,
  SyntaxKind.ExportSpecifier,
  SyntaxKind.ExportAssignment,
  SyntaxKind.NamespaceExport,
]);

const TYPE_ANCESTOR_KINDS = new Set<SyntaxKind>([
  SyntaxKind.TypeReference,
  SyntaxKind.TypeQuery,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.TypeLiteral,
  SyntaxKind.IntersectionType,
  SyntaxKind.UnionType,
  SyntaxKind.ArrayType,
  SyntaxKind.TupleType,
  SyntaxKind.IndexedAccessType,
  SyntaxKind.TypeParameter,
]);

function isHeritageTypePosition(heritage: Node): boolean {
  if (!Node.isHeritageClause(heritage)) {
    return false;
  }
  if (heritage.getToken() === SyntaxKind.ImplementsKeyword) {
    return true;
  }
  const parent = heritage.getParent();
  return parent !== undefined && Node.isInterfaceDeclaration(parent);
}

function classifyReferenceKind(node: Node): RawReferenceKind {
  let current: Node | undefined = node;
  while (current !== undefined) {
    const kind = current.getKind();
    if (IMPORT_ANCESTOR_KINDS.has(kind)) {
      return "import";
    }
    if (EXPORT_ANCESTOR_KINDS.has(kind)) {
      return "export";
    }
    if (kind === SyntaxKind.HeritageClause) {
      return isHeritageTypePosition(current) ? "type" : "value";
    }
    if (TYPE_ANCESTOR_KINDS.has(kind)) {
      return "type";
    }
    if (
      Node.isBlock(current) ||
      Node.isCallExpression(current) ||
      Node.isNewExpression(current) ||
      Node.isVariableDeclaration(current)
    ) {
      break;
    }
    current = current.getParent();
  }
  return "value";
}

function extractLinePreview(
  managedProject: ManagedTsProject,
  sourceFile: SourceFile,
  lineNumber: number,
): string {
  const lines = sourceFile.getFullText().split(/\r?\n/);
  const rawLine = lines[lineNumber - 1] ?? "";
  const sanitized = managedProject.sanitizeText(rawLine).trim().replace(/\s+/g, " ");
  if (sanitized.length <= MAX_PREVIEW_LENGTH) {
    return sanitized;
  }
  return `${sanitized.slice(0, MAX_PREVIEW_LENGTH - 3)}...`;
}

function compareReferences(
  left: RawSymbolReferenceLocation,
  right: RawSymbolReferenceLocation,
): number {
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

export function toRawSymbolSummary(indexed: IndexedTsSymbol): RawSymbolSummary {
  return {
    symbolId: indexed.symbolId,
    name: indexed.name,
    kind: indexed.kind,
    file: indexed.file,
    isExported: indexed.isExported,
    isDefaultExport: indexed.isDefaultExport,
    position: indexed.position,
  };
}

export function listTsRawSymbols(
  managedProject: ManagedTsProject,
  input: ListRawSymbolsInput = {},
): readonly RawSymbolSummary[] {
  let symbols: readonly IndexedTsSymbol[];
  if (input.file !== undefined) {
    const sourceFile = managedProject.getSourceFile(input.file);
    symbols = sourceFile !== null ? extractFileSymbols(input.file, sourceFile) : [];
  } else {
    symbols = extractProjectSymbols(managedProject);
  }

  return symbols
    .filter((symbol) => {
      if (input.kind !== undefined && symbol.kind !== input.kind) {
        return false;
      }
      if (input.exportedOnly === true && !symbol.isExported) {
        return false;
      }
      return true;
    })
    .map(toRawSymbolSummary);
}

export function findTsSymbolReferences(
  managedProject: ManagedTsProject,
  languageId: LanguageId,
  input: FindRawReferencesInput,
): Result<RawSymbolReferencesResult, LanguagePortError> {
  const resolved = resolveSymbolDeclaration(managedProject, input.symbolId);
  if (!resolved.ok) {
    return err({
      code: resolved.error.code === "INVALID_SYMBOL_ID" ? "INVALID_INPUT" : "SYMBOL_NOT_FOUND",
      languageId,
      message: resolved.error.message,
      causeCode: resolved.error.code,
    });
  }

  const includeDeclaration = input.includeDeclaration === true;
  const referencedSymbols = managedProject
    .getLanguageService()
    .findReferences(resolved.value.referenceTargetNode);

  const seen = new Set<string>();
  const locations: RawSymbolReferenceLocation[] = [];

  for (const referencedSymbol of referencedSymbols) {
    for (const entry of referencedSymbol.getReferences()) {
      const isDefinition = entry.isDefinition() === true;
      if (isDefinition && !includeDeclaration) {
        continue;
      }
      const sourceFile = entry.getSourceFile();
      const workspacePath = managedProject.resolveWorkspacePath(sourceFile);
      if (workspacePath === null) {
        continue;
      }
      const node = entry.getNode();
      const start = entry.getTextSpan().getStart();
      const { line, column } = sourceFile.getLineAndColumnAtPos(start);
      const dedupKey = `${workspacePath}:${line}:${column}`;
      if (seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);

      locations.push({
        file: workspacePath,
        position: { line, column },
        kind: classifyReferenceKind(node),
        isDefinition,
        preview: extractLinePreview(managedProject, sourceFile, line),
      });
    }
  }

  locations.sort(compareReferences);
  return ok({
    symbol: toRawSymbolSummary(resolved.value),
    references: locations,
  });
}
