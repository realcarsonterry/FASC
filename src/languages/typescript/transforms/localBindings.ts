import { Node, SyntaxKind, VariableDeclarationKind } from "ts-morph";
import type { SourceFile, Statement, VariableStatement } from "ts-morph";

export interface LocalTopLevelBinding {
  readonly name: string;
  readonly isExported: boolean;
  readonly isMutableVariable: boolean;
  readonly isConstVariable: boolean;
  readonly isNamespace: boolean;
  readonly isTypeOnly: boolean;
  readonly statement: Statement;
}

function collectLocalExportNames(sourceFile: SourceFile): ReadonlySet<string> {
  const exported = new Set<string>();
  for (const exportDecl of sourceFile.getExportDeclarations()) {
    if (exportDecl.hasModuleSpecifier()) {
      continue;
    }
    for (const spec of exportDecl.getNamedExports()) {
      exported.add(spec.getName());
    }
  }
  return exported;
}

function addVariableStatementBindings(
  statement: VariableStatement,
  localExportNames: ReadonlySet<string>,
  map: Map<string, LocalTopLevelBinding>,
): void {
  const declList = statement.getDeclarationList();
  const declKind = declList.getDeclarationKind();
  const isMutable = declKind === VariableDeclarationKind.Let || declKind === VariableDeclarationKind.Var;
  const isConst = declKind === VariableDeclarationKind.Const;
  const stmtExported = statement.isExported();

  for (const decl of declList.getDeclarations()) {
    const nameNode = decl.getNameNode();
    const ids = Node.isIdentifier(nameNode)
      ? [nameNode]
      : nameNode.getDescendantsOfKind(SyntaxKind.Identifier);
    for (const id of ids) {
      const name = id.getText();
      map.set(name, {
        name,
        isExported: stmtExported || localExportNames.has(name),
        isMutableVariable: isMutable,
        isConstVariable: isConst,
        isNamespace: false,
        isTypeOnly: false,
        statement,
      });
    }
  }
}

function registerNamedStatementBinding(
  statement: Statement,
  localExportNames: ReadonlySet<string>,
  bindings: Map<string, LocalTopLevelBinding>,
): void {
  if (Node.isVariableStatement(statement)) {
    addVariableStatementBindings(statement, localExportNames, bindings);
    return;
  }
  if (Node.isFunctionDeclaration(statement) || Node.isClassDeclaration(statement)) {
    const name = statement.getName();
    if (name !== undefined) {
      bindings.set(name, {
        name,
        isExported: statement.isExported() || localExportNames.has(name),
        isMutableVariable: false,
        isConstVariable: false,
        isNamespace: false,
        isTypeOnly: false,
        statement,
      });
    }
    return;
  }
  if (Node.isInterfaceDeclaration(statement) || Node.isTypeAliasDeclaration(statement)) {
    const name = statement.getName();
    bindings.set(name, {
      name,
      isExported: statement.isExported() || localExportNames.has(name),
      isMutableVariable: false,
      isConstVariable: false,
      isNamespace: false,
      isTypeOnly: true,
      statement,
    });
    return;
  }
  if (Node.isEnumDeclaration(statement) || Node.isModuleDeclaration(statement)) {
    const name = statement.getName();
    bindings.set(name, {
      name,
      isExported: statement.isExported() || localExportNames.has(name),
      isMutableVariable: false,
      isConstVariable: false,
      isNamespace: Node.isModuleDeclaration(statement),
      isTypeOnly: false,
      statement,
    });
  }
}

export function collectLocalTopLevelBindings(
  sourceFile: SourceFile,
): ReadonlyMap<string, LocalTopLevelBinding> {
  const localExportNames = collectLocalExportNames(sourceFile);
  const bindings = new Map<string, LocalTopLevelBinding>();
  for (const statement of sourceFile.getStatements()) {
    registerNamedStatementBinding(statement, localExportNames, bindings);
  }
  return bindings;
}
