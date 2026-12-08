import crypto from "node:crypto";
import { Node, SyntaxKind } from "ts-morph";
import type {
  ArrayBindingPattern,
  ClassDeclaration,
  FunctionDeclaration,
  ObjectBindingPattern,
  SourceFile,
  Statement,
  VariableStatement,
} from "ts-morph";
import { ANONYMOUS_DEFAULT_SYMBOL_NAME } from "../../../shared/symbolId.js";
import type { SymbolKind } from "../../../shared/symbolId.js";

export interface RawSymbolCandidate {
  readonly name: string;
  readonly kind: SymbolKind;
  readonly isExported: boolean;
  readonly isDefaultExport: boolean;
  readonly declarationNode: Node;
  readonly referenceTargetNode: Node;
  readonly overloadSignatureKey?: string;
  readonly isFunctionImplementation?: boolean;
}

interface LocalExportFlags {
  readonly namedExports: ReadonlySet<string>;
  readonly defaultExportIdentifier: string | null;
}

function normalizeCodeSnippet(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function computeFunctionSignatureHash(decl: FunctionDeclaration): string {
  const typeParams = decl.getTypeParameters().map((tp) => normalizeCodeSnippet(tp.getText()));
  const params = decl.getParameters().map((param) => normalizeCodeSnippet(param.getText()));
  const returnTypeNode = decl.getReturnTypeNode();
  const returnPart = returnTypeNode !== undefined ? normalizeCodeSnippet(returnTypeNode.getText()) : "";
  const canonical = `<${typeParams.join(",")}>(${params.join(",")})=>${returnPart}`;
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 8);
}

function collectLocalExportFlags(sourceFile: SourceFile): LocalExportFlags {
  const namedExports = new Set<string>();
  let defaultExportIdentifier: string | null = null;

  for (const exportDecl of sourceFile.getExportDeclarations()) {
    if (exportDecl.hasModuleSpecifier()) {
      continue;
    }
    for (const specifier of exportDecl.getNamedExports()) {
      namedExports.add(specifier.getName());
    }
  }

  for (const exportAssign of sourceFile.getExportAssignments()) {
    if (exportAssign.isExportEquals()) {
      continue;
    }
    const expr = exportAssign.getExpression();
    if (Node.isIdentifier(expr)) {
      defaultExportIdentifier = expr.getText();
      namedExports.add(defaultExportIdentifier);
    }
  }

  return { namedExports, defaultExportIdentifier };
}

function findDefaultKeywordNode(node: Node): Node {
  for (const child of node.getChildrenOfKind(SyntaxKind.DefaultKeyword)) {
    return child;
  }
  return node;
}

function collectBindingIdentifiers(
  pattern: ObjectBindingPattern | ArrayBindingPattern,
  output: Node[],
): void {
  for (const element of pattern.getElements()) {
    if (!Node.isBindingElement(element)) {
      continue;
    }
    const childName = element.getNameNode();
    if (Node.isIdentifier(childName)) {
      output.push(childName);
    } else if (Node.isObjectBindingPattern(childName) || Node.isArrayBindingPattern(childName)) {
      collectBindingIdentifiers(childName, output);
    }
  }
}

function collectVariableCandidates(
  statement: VariableStatement,
  localExports: LocalExportFlags,
  output: RawSymbolCandidate[],
): void {
  const stmtExported = statement.isExported();
  for (const decl of statement.getDeclarationList().getDeclarations()) {
    const nameNode = decl.getNameNode();
    const identifiers: Node[] = [];
    if (Node.isIdentifier(nameNode)) {
      identifiers.push(nameNode);
    } else if (Node.isObjectBindingPattern(nameNode) || Node.isArrayBindingPattern(nameNode)) {
      collectBindingIdentifiers(nameNode, identifiers);
    }

    for (const identifier of identifiers) {
      const name = identifier.getText();
      output.push({
        name,
        kind: "variable",
        isExported: stmtExported || localExports.namedExports.has(name),
        isDefaultExport: localExports.defaultExportIdentifier === name,
        declarationNode: decl,
        referenceTargetNode: identifier,
      });
    }
  }
}

function collectFunctionCandidate(
  statement: FunctionDeclaration,
  localExports: LocalExportFlags,
): RawSymbolCandidate | null {
  const nameNode = statement.getNameNode();
  const isDefault = statement.isDefaultExport();
  if (nameNode === undefined && !isDefault) {
    return null;
  }

  const name = nameNode?.getText() ?? ANONYMOUS_DEFAULT_SYMBOL_NAME;
  const hasBody = statement.getBody() !== undefined;
  const base: RawSymbolCandidate = {
    name,
    kind: "function",
    isExported: statement.isExported() || isDefault || localExports.namedExports.has(name),
    isDefaultExport: isDefault || localExports.defaultExportIdentifier === name,
    declarationNode: statement,
    referenceTargetNode: nameNode ?? findDefaultKeywordNode(statement),
    isFunctionImplementation: hasBody,
  };

  if (!hasBody) {
    return {
      ...base,
      overloadSignatureKey: `ov:${computeFunctionSignatureHash(statement)}`,
    };
  }
  return base;
}

function collectClassCandidate(
  statement: ClassDeclaration,
  localExports: LocalExportFlags,
): RawSymbolCandidate | null {
  const nameNode = statement.getNameNode();
  const isDefault = statement.isDefaultExport();
  if (nameNode === undefined && !isDefault) {
    return null;
  }
  const name = nameNode?.getText() ?? ANONYMOUS_DEFAULT_SYMBOL_NAME;
  return {
    name,
    kind: "class",
    isExported: statement.isExported() || isDefault || localExports.namedExports.has(name),
    isDefaultExport: isDefault || localExports.defaultExportIdentifier === name,
    declarationNode: statement,
    referenceTargetNode: nameNode ?? findDefaultKeywordNode(statement),
  };
}

function collectStatementCandidates(
  statement: Statement,
  localExports: LocalExportFlags,
  output: RawSymbolCandidate[],
): void {
  if (Node.isFunctionDeclaration(statement)) {
    const fn = collectFunctionCandidate(statement, localExports);
    if (fn !== null) {
      output.push(fn);
    }
    return;
  }
  if (Node.isClassDeclaration(statement)) {
    const cls = collectClassCandidate(statement, localExports);
    if (cls !== null) {
      output.push(cls);
    }
    return;
  }
  if (Node.isInterfaceDeclaration(statement)) {
    const name = statement.getName();
    output.push({
      name,
      kind: "interface",
      isExported: statement.isExported() || localExports.namedExports.has(name),
      isDefaultExport: localExports.defaultExportIdentifier === name,
      declarationNode: statement,
      referenceTargetNode: statement.getNameNode(),
    });
    return;
  }
  if (Node.isTypeAliasDeclaration(statement)) {
    const name = statement.getName();
    output.push({
      name,
      kind: "type",
      isExported: statement.isExported() || localExports.namedExports.has(name),
      isDefaultExport: localExports.defaultExportIdentifier === name,
      declarationNode: statement,
      referenceTargetNode: statement.getNameNode(),
    });
    return;
  }
  if (Node.isVariableStatement(statement)) {
    collectVariableCandidates(statement, localExports, output);
  }
}

function collectAnonymousDefaultAssignments(
  sourceFile: SourceFile,
  declaredNames: ReadonlySet<string>,
  output: RawSymbolCandidate[],
): void {
  for (const exportAssign of sourceFile.getExportAssignments()) {
    if (exportAssign.isExportEquals()) {
      continue;
    }
    const expr = exportAssign.getExpression();
    if (Node.isIdentifier(expr) && declaredNames.has(expr.getText())) {
      continue;
    }
    output.push({
      name: ANONYMOUS_DEFAULT_SYMBOL_NAME,
      kind: "variable",
      isExported: true,
      isDefaultExport: true,
      declarationNode: exportAssign,
      referenceTargetNode: findDefaultKeywordNode(exportAssign),
    });
  }
}

export function collectFileSymbolCandidates(sourceFile: SourceFile): readonly RawSymbolCandidate[] {
  const localExports = collectLocalExportFlags(sourceFile);
  const candidates: RawSymbolCandidate[] = [];

  for (const statement of sourceFile.getStatements()) {
    collectStatementCandidates(statement, localExports, candidates);
  }

  const declaredNames = new Set(candidates.map((item) => item.name));
  collectAnonymousDefaultAssignments(sourceFile, declaredNames, candidates);
  return candidates;
}
