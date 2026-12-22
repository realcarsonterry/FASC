import { ts } from "ts-morph";

function collectBindingNames(name: ts.BindingName, target: Set<string>): void {
  if (ts.isIdentifier(name)) {
    target.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      collectBindingNames(element.name, target);
    }
  }
}

function collectImportClauseBindings(clause: ts.ImportClause, target: Set<string>): void {
  if (clause.name !== undefined) target.add(clause.name.text);
  const bindings = clause.namedBindings;
  if (bindings === undefined) return;
  if (ts.isNamespaceImport(bindings)) {
    target.add(bindings.name.text);
    return;
  }
  for (const spec of bindings.elements) {
    target.add(spec.name.text);
  }
}

function collectStatementBindings(stmt: ts.Statement, target: Set<string>): void {
  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      collectBindingNames(decl.name, target);
    }
    return;
  }
  if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name !== undefined) {
    target.add(stmt.name.text);
    return;
  }
  if (ts.isImportDeclaration(stmt) && stmt.importClause !== undefined) {
    collectImportClauseBindings(stmt.importClause, target);
  }
}

function isVarDeclarationList(declList: ts.VariableDeclarationList): boolean {
  return (declList.flags & ts.NodeFlags.BlockScoped) === 0;
}

function collectHoistedVarBindings(node: ts.Node, target: Set<string>): void {
  ts.forEachChild(node, (child) => {
    if (ts.isFunctionLike(child) || ts.isClassLike(child)) return;
    if (ts.isVariableStatement(child) && isVarDeclarationList(child.declarationList)) {
      for (const decl of child.declarationList.declarations) {
        collectBindingNames(decl.name, target);
      }
      return;
    }
    if (
      (ts.isForStatement(child) || ts.isForInStatement(child) || ts.isForOfStatement(child)) &&
      child.initializer !== undefined &&
      ts.isVariableDeclarationList(child.initializer) &&
      isVarDeclarationList(child.initializer)
    ) {
      for (const decl of child.initializer.declarations) {
        collectBindingNames(decl.name, target);
      }
    }
    if (ts.isFunctionDeclaration(child) && child.name !== undefined) {
      target.add(child.name.text);
      return;
    }
    collectHoistedVarBindings(child, target);
  });
}

function collectForLoopBindings(
  node: ts.ForStatement | ts.ForInStatement | ts.ForOfStatement,
): Set<string> | null {
  if (node.initializer === undefined || !ts.isVariableDeclarationList(node.initializer)) {
    return null;
  }
  const names = new Set<string>();
  for (const decl of node.initializer.declarations) {
    collectBindingNames(decl.name, names);
  }
  return names;
}

function collectFunctionScopeBindings(node: ts.SignatureDeclarationBase): Set<string> {
  const names = new Set<string>();
  if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name !== undefined) {
    names.add(node.name.text);
  }
  for (const param of node.parameters) collectBindingNames(param.name, names);
  const body = (node as ts.FunctionLikeDeclaration).body;
  if (body !== undefined) collectHoistedVarBindings(body, names);
  return names;
}

function collectCaseBlockBindings(node: ts.CaseBlock): Set<string> {
  const names = new Set<string>();
  for (const clause of node.clauses) {
    for (const stmt of clause.statements) collectStatementBindings(stmt, names);
  }
  return names;
}

export function collectJsScopeBindings(node: ts.Node): Set<string> | null {
  if (ts.isSourceFile(node)) {
    const names = new Set<string>();
    for (const stmt of node.statements) collectStatementBindings(stmt, names);
    collectHoistedVarBindings(node, names);
    return names;
  }
  if (ts.isBlock(node)) {
    const names = new Set<string>();
    for (const stmt of node.statements) collectStatementBindings(stmt, names);
    return names;
  }
  if (ts.isCaseBlock(node)) {
    return collectCaseBlockBindings(node);
  }
  if (ts.isFunctionLike(node)) {
    return collectFunctionScopeBindings(node);
  }
  if (ts.isClassExpression(node) && node.name !== undefined) {
    return new Set([node.name.text]);
  }
  if (ts.isCatchClause(node) && node.variableDeclaration !== undefined) {
    const names = new Set<string>();
    collectBindingNames(node.variableDeclaration.name, names);
    return names;
  }
  if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
    return collectForLoopBindings(node);
  }
  return null;
}

export function isJsIdentifierShadowed(
  scopes: readonly ReadonlySet<string>[],
  identifier: string,
): boolean {
  return scopes.some((scope) => scope.has(identifier));
}
