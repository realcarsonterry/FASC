import { Node, SyntaxKind } from "ts-morph";
import type {
  ExportDeclaration,
  ImportDeclaration,
  SourceFile,
  Statement,
} from "ts-morph";
import { formatImportOrExportStatementLine } from "./styleAndCommentFidelity.js";
import type { LocalFileStyle } from "./styleAndCommentFidelity.js";

export interface NamedImportSpecRequest {
  readonly specifier: string;
  readonly importedName: string;
  readonly localName: string;
  readonly isTypeOnly: boolean;
}

export interface DefaultOrNamespaceImportRequest {
  readonly specifier: string;
  readonly kind: "default" | "namespace";
  readonly localName: string;
  readonly isTypeOnly: boolean;
}

export interface ReExportRequest {
  readonly specifier: string;
  readonly importedName: string;
  readonly exportedName: string;
  readonly isTypeOnly: boolean;
}

export interface ExtractedDeclarationRange {
  readonly removeStart: number;
  readonly removeEnd: number;
  readonly declarationText: string;
  readonly commentPrefixLength: number;
}

export function extractDeclarationWithAttachedComments(
  sourceFile: SourceFile,
  statement: Statement,
): ExtractedDeclarationRange {
  const fullText = sourceFile.getFullText();
  const stmtStart = statement.getStart();
  const stmtEnd = statement.getEnd();

  let attachedStart = stmtStart;
  const commentRanges = statement.getLeadingCommentRanges();
  for (let i = commentRanges.length - 1; i >= 0; i -= 1) {
    const range = commentRanges[i];
    if (range === undefined) {
      continue;
    }
    const gap = fullText.slice(range.getEnd(), attachedStart);
    if (/\r?\n[ \t]*\r?\n/.test(gap)) {
      break;
    }
    attachedStart = range.getPos();
  }

  let removeStart = attachedStart;
  while (removeStart > 0 && (fullText[removeStart - 1] === " " || fullText[removeStart - 1] === "\t")) {
    removeStart -= 1;
  }

  let removeEnd = stmtEnd;
  while (removeEnd < fullText.length && (fullText[removeEnd] === " " || fullText[removeEnd] === "\t")) {
    removeEnd += 1;
  }
  if (fullText.slice(removeEnd, removeEnd + 2) === "\r\n") {
    removeEnd += 2;
  } else if (fullText[removeEnd] === "\n") {
    removeEnd += 1;
  }
  if (fullText.slice(removeEnd, removeEnd + 2) === "\r\n") {
    removeEnd += 2;
  } else if (fullText[removeEnd] === "\n") {
    removeEnd += 1;
  }

  return {
    removeStart,
    removeEnd,
    declarationText: fullText.slice(attachedStart, stmtEnd),
    commentPrefixLength: stmtStart - attachedStart,
  };
}

export function ensureExportedDeclarationText(
  statement: Statement,
  extracted: ExtractedDeclarationRange,
): string {
  const alreadyHasExportModifier =
    Node.isExportable(statement) && statement.hasExportKeyword();
  if (alreadyHasExportModifier) {
    return extracted.declarationText;
  }
  const comments = extracted.declarationText.slice(0, extracted.commentPrefixLength);
  const body = extracted.declarationText.slice(extracted.commentPrefixLength);
  return `${comments}export ${body}`;
}

export function addOrMergeNamedImport(
  sourceFile: SourceFile,
  request: NamedImportSpecRequest,
  style?: LocalFileStyle,
): void {
  const existingDecls = sourceFile
    .getImportDeclarations()
    .filter((decl) => decl.getModuleSpecifierValue() === request.specifier);

  for (const decl of existingDecls) {
    for (const spec of decl.getNamedImports()) {
      const existingLocal = spec.getAliasNode()?.getText() ?? spec.getName();
      if (spec.getName() === request.importedName && existingLocal === request.localName) {
        if (!request.isTypeOnly && decl.isTypeOnly()) {
          decl.setIsTypeOnly(false);
        }
        if (!request.isTypeOnly && spec.isTypeOnly()) {
          spec.setIsTypeOnly(false);
        }
        return;
      }
    }
  }

  const compatible = existingDecls.find(
    (decl) =>
      decl.isTypeOnly() === request.isTypeOnly &&
      decl.getNamespaceImport() === undefined &&
      (decl.getDefaultImport() === undefined || !request.isTypeOnly),
  );

  const namedSpec =
    request.localName !== request.importedName
      ? { name: request.importedName, alias: request.localName }
      : { name: request.importedName };

  if (compatible !== undefined) {
    compatible.addNamedImport(namedSpec);
    return;
  }

  const added = sourceFile.addImportDeclaration({
    moduleSpecifier: request.specifier,
    isTypeOnly: request.isTypeOnly,
    namedImports: [namedSpec],
  });
  if (style !== undefined) {
    added.replaceWithText(formatImportOrExportStatementLine(added.getText(), style));
  }
}

export function addOrMergeDefaultOrNamespaceImport(
  sourceFile: SourceFile,
  request: DefaultOrNamespaceImportRequest,
  style?: LocalFileStyle,
): void {
  const existingDecls = sourceFile
    .getImportDeclarations()
    .filter((decl) => decl.getModuleSpecifierValue() === request.specifier);

  for (const decl of existingDecls) {
    if (request.kind === "default" && decl.getDefaultImport()?.getText() === request.localName) {
      return;
    }
    if (request.kind === "namespace" && decl.getNamespaceImport()?.getText() === request.localName) {
      return;
    }
  }

  const added =
    request.kind === "default"
      ? sourceFile.addImportDeclaration({
          moduleSpecifier: request.specifier,
          isTypeOnly: request.isTypeOnly,
          defaultImport: request.localName,
        })
      : sourceFile.addImportDeclaration({
          moduleSpecifier: request.specifier,
          isTypeOnly: request.isTypeOnly,
          namespaceImport: request.localName,
        });
  if (style !== undefined) {
    added.replaceWithText(formatImportOrExportStatementLine(added.getText(), style));
  }
}

export function addOrMergeReExport(
  sourceFile: SourceFile,
  request: ReExportRequest,
  style?: LocalFileStyle,
): void {
  const existingDecls = sourceFile
    .getExportDeclarations()
    .filter(
      (decl) =>
        decl.hasModuleSpecifier() &&
        decl.getModuleSpecifierValue() === request.specifier &&
        !decl.isNamespaceExport(),
    );

  for (const decl of existingDecls) {
    for (const spec of decl.getNamedExports()) {
      const existingExported = spec.getAliasNode()?.getText() ?? spec.getName();
      if (spec.getName() === request.importedName && existingExported === request.exportedName) {
        return;
      }
    }
  }

  const compatible = existingDecls.find((decl) => decl.isTypeOnly() === request.isTypeOnly);
  const namedSpec =
    request.exportedName !== request.importedName
      ? { name: request.importedName, alias: request.exportedName }
      : { name: request.importedName };

  if (compatible !== undefined) {
    compatible.addNamedExport(namedSpec);
    return;
  }

  const added = sourceFile.addExportDeclaration({
    moduleSpecifier: request.specifier,
    isTypeOnly: request.isTypeOnly,
    namedExports: [namedSpec],
  });
  if (style !== undefined) {
    added.replaceWithText(formatImportOrExportStatementLine(added.getText(), style));
  }
}

export function removeEmptyImportDeclaration(decl: ImportDeclaration): void {
  if (
    decl.getDefaultImport() === undefined &&
    decl.getNamespaceImport() === undefined &&
    decl.getNamedImports().length === 0
  ) {
    decl.remove();
  }
}

export function removeEmptyExportDeclaration(decl: ExportDeclaration): void {
  if (!decl.isNamespaceExport() && decl.getNamedExports().length === 0) {
    decl.remove();
  }
}

export function hasRemainingIdentifierUsage(sourceFile: SourceFile, localName: string): boolean {
  for (const id of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.getText() !== localName) {
      continue;
    }
    if (id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined) {
      continue;
    }
    const parent = id.getParent();
    if (parent !== undefined && Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) {
      continue;
    }
    if (parent !== undefined && Node.isPropertyAssignment(parent) && parent.getNameNode() === id) {
      continue;
    }
    if (parent !== undefined && Node.isPropertySignature(parent) && parent.getNameNode() === id) {
      continue;
    }
    return true;
  }
  return false;
}

function pickCollisionFreeLocalName(
  sourceFile: SourceFile,
  preferred: string,
  nsFallbackPrefix: string,
): string {
  const usedNames = new Set<string>();
  for (const id of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
    usedNames.add(id.getText());
  }
  if (!usedNames.has(preferred)) {
    return preferred;
  }
  const base = `${nsFallbackPrefix}_${preferred}`;
  if (!usedNames.has(base)) {
    return base;
  }
  let suffix = 2;
  while (usedNames.has(`${base}_${suffix}`)) {
    suffix += 1;
  }
  return `${base}_${suffix}`;
}

export function rewriteNamespaceMemberUsages(
  consumerFile: SourceFile,
  importDecl: ImportDeclaration,
  importedName: string,
  targetSpecifier: string,
  isTypeOnly: boolean,
): void {
  const nsImport = importDecl.getNamespaceImport();
  if (nsImport === undefined) {
    return;
  }
  const nsName = nsImport.getText();
  const chosenLocal = pickCollisionFreeLocalName(consumerFile, importedName, nsName);

  const propAccesses = consumerFile
    .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
    .filter(
      (node) =>
        Node.isIdentifier(node.getExpression()) &&
        node.getExpression().getText() === nsName &&
        node.getName() === importedName,
    );
  for (const access of propAccesses) {
    if (!access.wasForgotten()) {
      access.replaceWithText(chosenLocal);
    }
  }

  const qualifiedNames = consumerFile
    .getDescendantsOfKind(SyntaxKind.QualifiedName)
    .filter(
      (node) =>
        Node.isIdentifier(node.getLeft()) &&
        node.getLeft().getText() === nsName &&
        node.getRight().getText() === importedName,
    );
  for (const qName of qualifiedNames) {
    if (!qName.wasForgotten()) {
      qName.replaceWithText(chosenLocal);
    }
  }

  addOrMergeNamedImport(consumerFile, {
    specifier: targetSpecifier,
    importedName,
    localName: chosenLocal,
    isTypeOnly,
  });

  if (!hasRemainingIdentifierUsage(consumerFile, nsName)) {
    importDecl.removeNamespaceImport();
    removeEmptyImportDeclaration(importDecl);
  }
}
