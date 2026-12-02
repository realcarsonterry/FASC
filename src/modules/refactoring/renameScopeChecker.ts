import { Node, SyntaxKind } from "ts-morph";
import type { SourceFile, Statement, TypeChecker } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { PlannedRenameEdit, RefactoringError } from "./domain/refactoringTypes.js";
import { collectLocalTopLevelBindings } from "./localBindings.js";
import type { CheckedRenameCandidate } from "./renameSupportChecker.js";
import { getNodePosition, isNonReferenceIdentifier } from "./runtimePurityGuards.js";

function collectImportedLocalNames(sourceFile: SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const imp of sourceFile.getImportDeclarations()) {
    const def = imp.getDefaultImport();
    if (def !== undefined) {
      names.add(def.getText());
    }
    const ns = imp.getNamespaceImport();
    if (ns !== undefined) {
      names.add(ns.getText());
    }
    for (const spec of imp.getNamedImports()) {
      names.add(spec.getAliasNode()?.getText() ?? spec.getName());
    }
  }
  return names;
}

function collectBindingPatternNames(node: Node, out: Set<string>): void {
  if (Node.isIdentifier(node)) {
    out.add(node.getText());
    return;
  }
  for (const id of node.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const parent = id.getParent();
    if (parent !== undefined && Node.isBindingElement(parent) && parent.getNameNode() === id) {
      out.add(id.getText());
    }
  }
}

function collectStatementDeclaredNames(stmt: Statement, out: Set<string>): void {
  if (Node.isVariableStatement(stmt)) {
    for (const decl of stmt.getDeclarationList().getDeclarations()) {
      collectBindingPatternNames(decl.getNameNode(), out);
    }
    return;
  }
  if (
    Node.isFunctionDeclaration(stmt) ||
    Node.isClassDeclaration(stmt) ||
    Node.isInterfaceDeclaration(stmt) ||
    Node.isTypeAliasDeclaration(stmt) ||
    Node.isEnumDeclaration(stmt) ||
    Node.isModuleDeclaration(stmt)
  ) {
    const name = stmt.getName();
    if (name !== undefined) {
      out.add(name);
    }
  }
}

function collectFunctionLikeBindings(scope: Node, out: Set<string>): void {
  if (Node.isParametered(scope)) {
    for (const param of scope.getParameters()) {
      collectBindingPatternNames(param.getNameNode(), out);
    }
  }
  if (Node.isFunctionExpression(scope)) {
    const fnName = scope.getName();
    if (fnName !== undefined) {
      out.add(fnName);
    }
  }
  if (Node.isTypeParametered(scope)) {
    for (const tp of scope.getTypeParameters()) {
      out.add(tp.getName());
    }
  }
}

function collectLoopAndCatchBindings(scope: Node, out: Set<string>): void {
  if (Node.isCatchClause(scope)) {
    const varDecl = scope.getVariableDeclaration();
    if (varDecl !== undefined) {
      collectBindingPatternNames(varDecl.getNameNode(), out);
    }
    return;
  }
  if (Node.isForStatement(scope) || Node.isForInStatement(scope) || Node.isForOfStatement(scope)) {
    const init = scope.getInitializer();
    if (init !== undefined && Node.isVariableDeclarationList(init)) {
      for (const decl of init.getDeclarations()) {
        collectBindingPatternNames(decl.getNameNode(), out);
      }
    }
  }
}

function collectSingleScopeBindings(scope: Node, out: Set<string>): void {
  if (Node.isBlock(scope)) {
    for (const stmt of scope.getStatements()) {
      collectStatementDeclaredNames(stmt, out);
    }
    return;
  }
  collectFunctionLikeBindings(scope, out);
  collectLoopAndCatchBindings(scope, out);
}

function hasEnclosingScopeBinding(node: Node, targetName: string): boolean {
  let current: Node | undefined = node.getParent();
  while (current !== undefined && !Node.isSourceFile(current)) {
    const names = new Set<string>();
    collectSingleScopeBindings(current, names);
    if (names.has(targetName)) {
      return true;
    }
    current = current.getParent();
  }
  return false;
}

function isInsideImportOrExport(node: Node): boolean {
  return (
    node.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined ||
    node.getFirstAncestorByKind(SyntaxKind.ExportDeclaration) !== undefined
  );
}

function findShadowedOuterReference(
  sourceFile: SourceFile,
  newName: string,
  editStartsInFile: ReadonlySet<number>,
  typeChecker: TypeChecker,
): Node | null {
  for (const id of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (
      id.getText() !== newName ||
      editStartsInFile.has(id.getStart()) ||
      isNonReferenceIdentifier(id) ||
      isInsideImportOrExport(id)
    ) {
      continue;
    }
    const sym = typeChecker.getSymbolAtLocation(id);
    if (sym === undefined) {
      continue;
    }
    const isBoundInsideFile = sym
      .getDeclarations()
      .some((decl) => decl.getSourceFile() === sourceFile);
    if (!isBoundInsideFile) {
      return id;
    }
  }
  return null;
}

function checkTopLevelNameCollision(
  sourceFile: SourceFile,
  filePath: WorkspacePath,
  candidate: CheckedRenameCandidate,
  editStartsInFile: ReadonlySet<number>,
  typeChecker: TypeChecker,
): RefactoringError | null {
  const localBindings = collectLocalTopLevelBindings(sourceFile);
  const existingLocal = localBindings.get(candidate.newName);
  if (existingLocal !== undefined && existingLocal.statement !== candidate.statement) {
    return {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Cannot rename '${candidate.indexedSymbol.name}' to '${candidate.newName}': top-level symbol '${candidate.newName}' already exists in '${filePath}'.`,
      evidence: {
        symbolId: candidate.indexedSymbol.symbolId,
        file: filePath,
        position: getNodePosition(sourceFile, existingLocal.statement),
      },
    };
  }
  if (collectImportedLocalNames(sourceFile).has(candidate.newName)) {
    return {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Cannot rename '${candidate.indexedSymbol.name}' to '${candidate.newName}': '${candidate.newName}' is already imported in '${filePath}'.`,
      evidence: { symbolId: candidate.indexedSymbol.symbolId, file: filePath },
    };
  }
  const shadowed = findShadowedOuterReference(
    sourceFile,
    candidate.newName,
    editStartsInFile,
    typeChecker,
  );
  if (shadowed !== null) {
    return {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Renaming '${candidate.indexedSymbol.name}' to '${candidate.newName}' would shadow an outer/global reference to '${candidate.newName}' in '${filePath}'.`,
      evidence: {
        symbolId: candidate.indexedSymbol.symbolId,
        file: filePath,
        position: getNodePosition(sourceFile, shadowed),
      },
    };
  }
  return null;
}

export function checkRenameScopeConflicts(input: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedRenameCandidate;
  readonly edits: readonly PlannedRenameEdit[];
  readonly unaliasedImportFiles: ReadonlySet<WorkspacePath>;
}): RefactoringError | null {
  const { managedProject, candidate, edits, unaliasedImportFiles } = input;
  const typeChecker = managedProject.getTypeChecker();

  const editStartsByFile = new Map<WorkspacePath, Set<number>>();
  for (const edit of edits) {
    const set = editStartsByFile.get(edit.file) ?? new Set<number>();
    set.add(edit.start);
    editStartsByFile.set(edit.file, set);
  }

  const topLevelFilesToCheck = new Set<WorkspacePath>([
    candidate.sourcePath,
    ...unaliasedImportFiles,
  ]);
  for (const filePath of topLevelFilesToCheck) {
    const sf = managedProject.getSourceFile(filePath);
    if (sf === null) {
      continue;
    }
    const errDetail = checkTopLevelNameCollision(
      sf,
      filePath,
      candidate,
      editStartsByFile.get(filePath) ?? new Set<number>(),
      typeChecker,
    );
    if (errDetail !== null) {
      return errDetail;
    }
  }

  for (const edit of edits) {
    if (edit.kind !== "reference" && edit.kind !== "shorthand-property") {
      continue;
    }
    const sf = managedProject.getSourceFile(edit.file);
    const node = sf?.getDescendantAtPos(edit.start);
    if (sf !== null && node !== undefined && hasEnclosingScopeBinding(node, candidate.newName)) {
      return {
        code: "SYMBOL_NAME_CONFLICT",
        message: `Renaming '${candidate.indexedSymbol.name}' to '${candidate.newName}' at '${edit.file}:${String(edit.line)}' would be captured by an enclosing local binding named '${candidate.newName}'.`,
        evidence: {
          symbolId: candidate.indexedSymbol.symbolId,
          file: edit.file,
          position: { line: edit.line, column: edit.column },
        },
      };
    }
  }

  return null;
}
