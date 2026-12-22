import { Node, SyntaxKind, VariableDeclarationKind } from "ts-morph";
import type { SourceFile, Statement, VariableStatement } from "ts-morph";
import { computeContentFingerprint } from "../../../platform/fs/atomicWrite.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { resolveSymbolDeclaration } from "../runtime/symbolRegistry.js";
import type { IndexedTsSymbol } from "../runtime/symbolRegistry.js";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  MovableSymbolKind,
  MoveClosureOptions,
  RefactoringError,
} from "../../contracts/public.js";
import { checkPlainClassDeclarationGuards } from "./privateClosureAnalyzer.js";
import { isSupportedMoveSymbolKind, isTypeOnlySymbolKind } from "./supportMatrix.js";
import { getNodePosition } from "./runtimePurityGuards.js";
import { runSemanticGuards } from "./semanticGuards.js";
import type { SemanticGuardAnalysis } from "./semanticGuards.js";
import { extractOwnedDeclarationRange } from "./styleAndCommentFidelity.js";
import {
  checkTargetSymbolConflict,
  validateTargetPathAndConflicts,
} from "./targetPathValidator.js";

export interface CheckedMoveCandidate {
  readonly indexedSymbol: IndexedTsSymbol;
  readonly symbolKind: MovableSymbolKind;
  readonly isTypeOnlySymbol: boolean;
  readonly statement: Statement;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly sourceFingerprint: string;
  readonly targetPath: WorkspacePath;
  readonly targetSourceFile: SourceFile | null;
  readonly targetFingerprint: string | null;
  readonly semanticAnalysis: SemanticGuardAnalysis;
  readonly closure?: MoveClosureOptions;
  readonly allowPlainClass?: boolean;
}

export interface SupportCheckInput {
  readonly managedProject: ManagedTsProject;
  readonly symbolId: string;
  readonly targetPath: string;
  readonly expectedSourceFingerprint?: string;
  readonly closure?: MoveClosureOptions;
  readonly allowPlainClass?: boolean;
}

function resolveTopLevelStatement(indexed: IndexedTsSymbol): Statement | null {
  if (Node.isVariableDeclaration(indexed.declarationNode)) {
    return indexed.declarationNode.getFirstAncestorByKind(SyntaxKind.VariableStatement) ?? null;
  }
  return Node.isStatement(indexed.declarationNode) ? indexed.declarationNode : null;
}

export function hasDefaultAliasExport(sourceFile: SourceFile, symbolName: string): boolean {
  for (const exportDecl of sourceFile.getExportDeclarations()) {
    if (exportDecl.hasModuleSpecifier()) continue;
    const isDefaultAlias = exportDecl
      .getNamedExports()
      .some((spec) => spec.getName() === symbolName && spec.getAliasNode()?.getText() === "default");
    if (isDefaultAlias) return true;
  }
  return false;
}

function matchesStatementName(stmt: Statement, targetName: string): "none" | "function" | "namespace" | "other" {
  if (Node.isFunctionDeclaration(stmt)) return stmt.getName() === targetName ? "function" : "none";
  if (Node.isModuleDeclaration(stmt)) return stmt.getName() === targetName ? "namespace" : "none";
  if (
    Node.isInterfaceDeclaration(stmt) ||
    Node.isTypeAliasDeclaration(stmt) ||
    Node.isClassDeclaration(stmt) ||
    Node.isEnumDeclaration(stmt)
  ) {
    return stmt.getName() === targetName ? "other" : "none";
  }
  if (Node.isVariableStatement(stmt)) {
    const hasVar = stmt.getDeclarationList().getDeclarations().some((d) => d.getNameNode().getText() === targetName);
    return hasVar ? "other" : "none";
  }
  return "none";
}

export function checkSameNameDeclarations(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  indexed: IndexedTsSymbol,
  statement: Statement,
): RefactoringError | null {
  let sameNameCount = 0;
  let hasNamespaceSameName = false;
  let functionSameNameCount = 0;

  for (const stmt of sourceFile.getStatements()) {
    const match = matchesStatementName(stmt, indexed.name);
    if (match === "none") continue;
    sameNameCount += 1;
    if (match === "function") functionSameNameCount += 1;
    else if (match === "namespace") hasNamespaceSameName = true;
  }

  const position = getNodePosition(sourceFile, statement);
  if (hasNamespaceSameName) {
    return {
      code: "UNSUPPORTED_NAMESPACE",
      message: `Symbol '${indexed.name}' merges with a namespace declaration, which is unsupported in v1.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    };
  }
  if (indexed.kind === "function" && functionSameNameCount > 1) {
    return {
      code: "UNSUPPORTED_FUNCTION_OVERLOAD",
      message: `Function '${indexed.name}' has overload signatures and is rejected in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    };
  }
  if (sameNameCount > 1) {
    return {
      code: "UNSUPPORTED_DECLARATION_MERGING",
      message: `Symbol '${indexed.name}' has merged declarations in '${sourcePath}' and is rejected in v1.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    };
  }
  return null;
}

function checkVariableStatementShape(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  indexed: IndexedTsSymbol,
  statement: VariableStatement,
): RefactoringError | null {
  const declList = statement.getDeclarationList();
  const declarations = declList.getDeclarations();
  const firstDecl = declarations[0];
  const position = getNodePosition(sourceFile, statement);

  if (declarations.length !== 1 || firstDecl === undefined || !Node.isIdentifier(firstDecl.getNameNode())) {
    return {
      code: "UNSUPPORTED_MULTI_DECLARATOR",
      message: `Variable '${indexed.name}' must be a single non-destructured declaration in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    };
  }
  if (declList.getDeclarationKind() !== VariableDeclarationKind.Const) {
    return {
      code: "UNSUPPORTED_VARIABLE_KIND",
      message: `Variable '${indexed.name}' uses mutable let/var declaration and is rejected in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    };
  }
  return null;
}

function checkDeclarationShapeGuards(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  indexed: IndexedTsSymbol,
  statement: Statement,
  isOptInClass: boolean,
): RefactoringError | null {
  if (isOptInClass && Node.isClassDeclaration(statement)) {
    return checkPlainClassDeclarationGuards(sourceFile, sourcePath, indexed.symbolId, statement);
  }
  if (Node.isFunctionDeclaration(statement) && (statement.isOverload() || statement.getOverloads().length > 0)) {
    return {
      code: "UNSUPPORTED_FUNCTION_OVERLOAD",
      message: `Function '${indexed.name}' has overload signatures and is rejected in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position: getNodePosition(sourceFile, statement) },
    };
  }
  const mergeErr = checkSameNameDeclarations(sourceFile, sourcePath, indexed, statement);
  if (mergeErr !== null) return mergeErr;
  return Node.isVariableStatement(statement)
    ? checkVariableStatementShape(sourceFile, sourcePath, indexed, statement)
    : null;
}

function checkDeclarationSupportMatrix(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  indexed: IndexedTsSymbol,
  statement: Statement,
  allowPlainClass: boolean,
): Result<MovableSymbolKind, RefactoringError> {
  const position = getNodePosition(sourceFile, statement);
  if (sourceFile.isDeclarationFile() || (Node.isAmbientable(statement) && statement.hasDeclareKeyword())) {
    return err({
      code: "UNSUPPORTED_AMBIENT_DECLARATION",
      message: `Ambient/declaration symbol '${indexed.name}' is not supported in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  if (indexed.isDefaultExport || hasDefaultAliasExport(sourceFile, indexed.name)) {
    return err({
      code: "UNSUPPORTED_DEFAULT_EXPORT",
      message: `Default export '${indexed.name}' is not supported in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  const isOptInClass = allowPlainClass && indexed.kind === "class" && Node.isClassDeclaration(statement);
  if (!isSupportedMoveSymbolKind(indexed.kind) && !isOptInClass) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Symbol kind '${indexed.kind}' for '${indexed.name}' is not supported in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  const shapeErr = checkDeclarationShapeGuards(sourceFile, sourcePath, indexed, statement, isOptInClass);
  if (shapeErr !== null) return err(shapeErr);
  return ok(isOptInClass ? "class" : (indexed.kind as MovableSymbolKind));
}

export interface ResolvedTopLevelSymbol {
  readonly indexed: IndexedTsSymbol;
  readonly sourceFile: SourceFile;
  readonly sourceFingerprint: string;
  readonly statement: Statement;
}

export function resolveTopLevelSourceSymbol(input: {
  readonly managedProject: ManagedTsProject;
  readonly symbolId: string;
  readonly expectedSourceFingerprint?: string;
}): Result<ResolvedTopLevelSymbol, RefactoringError> {
  const resolved = resolveSymbolDeclaration(input.managedProject, input.symbolId);
  if (!resolved.ok) {
    return err({
      code: resolved.error.code,
      message: resolved.error.message,
      evidence: { symbolId: input.symbolId },
    });
  }
  const indexed = resolved.value;
  const sourceFile = input.managedProject.getSourceFile(indexed.file);
  if (sourceFile === null) {
    return err({
      code: "SYMBOL_NOT_FOUND",
      message: `Source file '${indexed.file}' was not found in project.`,
      evidence: { symbolId: indexed.symbolId, file: indexed.file },
    });
  }
  const sourceFingerprint = computeContentFingerprint(sourceFile.getFullText());
  if (input.expectedSourceFingerprint !== undefined && input.expectedSourceFingerprint !== sourceFingerprint) {
    return err({
      code: "STALE_SOURCE_FINGERPRINT",
      message: `Source file '${indexed.file}' fingerprint does not match expectedSourceFingerprint.`,
      evidence: { symbolId: indexed.symbolId, file: indexed.file },
    });
  }
  const statement = resolveTopLevelStatement(indexed);
  if (statement === null || statement.getParent() !== sourceFile) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Symbol '${indexed.name}' is not a movable top-level declaration.`,
      evidence: { symbolId: indexed.symbolId, file: indexed.file, position: indexed.position },
    });
  }
  return ok({ indexed, sourceFile, sourceFingerprint, statement });
}

function validateMovedCommentsAndTargetConflicts(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly primaryStatement: Statement;
  readonly targetPath: WorkspacePath;
  readonly targetSourceFile: SourceFile | null;
  readonly movedPrivateBindings: SemanticGuardAnalysis["movedPrivateBindings"];
}): RefactoringError | null {
  const allMovedStmts = [params.primaryStatement, ...params.movedPrivateBindings.map((b) => b.statement)];
  for (const movedStmt of allMovedStmts) {
    const commentCheck = extractOwnedDeclarationRange({
      sourceFile: params.sourceFile,
      sourcePath: params.sourcePath,
      symbolId: params.symbolId,
      statement: movedStmt,
    });
    if (!commentCheck.ok) return commentCheck.error;
  }
  if (params.targetSourceFile !== null) {
    for (const priv of params.movedPrivateBindings) {
      const conflictErr = checkTargetSymbolConflict(
        params.targetSourceFile,
        params.targetPath,
        params.symbolId,
        priv.name,
      );
      if (conflictErr !== null) return conflictErr;
    }
  }
  return null;
}

export function checkMoveSymbolSupport(
  input: SupportCheckInput,
): Result<CheckedMoveCandidate, RefactoringError> {
  const sourceInfo = resolveTopLevelSourceSymbol(input);
  if (!sourceInfo.ok) return sourceInfo;
  const { indexed, sourceFile, sourceFingerprint, statement } = sourceInfo.value;

  const kindResult = checkDeclarationSupportMatrix(
    sourceFile,
    indexed.file,
    indexed,
    statement,
    input.allowPlainClass === true,
  );
  if (!kindResult.ok) return kindResult;

  const targetResult = validateTargetPathAndConflicts(
    input.managedProject,
    indexed.file,
    indexed.symbolId,
    indexed.name,
    input.targetPath,
  );
  if (!targetResult.ok) return targetResult;

  const semanticResult = runSemanticGuards({
    sourceFile,
    sourcePath: indexed.file,
    symbolId: indexed.symbolId,
    symbolName: indexed.name,
    statement,
    typeChecker: input.managedProject.getTypeChecker(),
    ...(input.closure !== undefined ? { closure: input.closure } : {}),
  });
  if (!semanticResult.ok) return semanticResult;

  const postErr = validateMovedCommentsAndTargetConflicts({
    sourceFile,
    sourcePath: indexed.file,
    symbolId: indexed.symbolId,
    primaryStatement: statement,
    targetPath: targetResult.value.targetPath,
    targetSourceFile: targetResult.value.targetSourceFile,
    movedPrivateBindings: semanticResult.value.movedPrivateBindings,
  });
  if (postErr !== null) return err(postErr);

  return ok({
    indexedSymbol: indexed,
    symbolKind: kindResult.value,
    isTypeOnlySymbol: isTypeOnlySymbolKind(kindResult.value),
    statement,
    sourceFile,
    sourcePath: indexed.file,
    sourceFingerprint,
    targetPath: targetResult.value.targetPath,
    targetSourceFile: targetResult.value.targetSourceFile,
    targetFingerprint: targetResult.value.targetFingerprint,
    semanticAnalysis: semanticResult.value,
    ...(input.closure !== undefined ? { closure: input.closure } : {}),
    ...(input.allowPlainClass !== undefined ? { allowPlainClass: input.allowPlainClass } : {}),
  });
}
