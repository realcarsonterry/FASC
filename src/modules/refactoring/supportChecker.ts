import { Node, SyntaxKind, VariableDeclarationKind } from "ts-morph";
import type { SourceFile, Statement, VariableStatement } from "ts-morph";
import { computeContentFingerprint } from "../../platform/fs/atomicWrite.js";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import { resolveSymbolDeclaration } from "../../platform/ts-project/symbolRegistry.js";
import type { IndexedTsSymbol } from "../../platform/ts-project/symbolRegistry.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  RefactoringError,
  SupportedMoveSymbolKind,
} from "./domain/refactoringTypes.js";
import { isSupportedMoveSymbolKind, isTypeOnlySymbolKind } from "./domain/supportMatrix.js";
import { getNodePosition } from "./runtimePurityGuards.js";
import { runSemanticGuards } from "./semanticGuards.js";
import type { SemanticGuardAnalysis } from "./semanticGuards.js";
import { validateTargetPathAndConflicts } from "./targetPathValidator.js";

export interface CheckedMoveCandidate {
  readonly indexedSymbol: IndexedTsSymbol;
  readonly symbolKind: SupportedMoveSymbolKind;
  readonly isTypeOnlySymbol: boolean;
  readonly statement: Statement;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly sourceFingerprint: string;
  readonly targetPath: WorkspacePath;
  readonly targetSourceFile: SourceFile | null;
  readonly targetFingerprint: string | null;
  readonly semanticAnalysis: SemanticGuardAnalysis;
}

export interface SupportCheckInput {
  readonly managedProject: ManagedTsProject;
  readonly symbolId: string;
  readonly targetPath: string;
  readonly expectedSourceFingerprint?: string;
}

function resolveTopLevelStatement(indexed: IndexedTsSymbol): Statement | null {
  if (Node.isVariableDeclaration(indexed.declarationNode)) {
    return indexed.declarationNode.getFirstAncestorByKind(SyntaxKind.VariableStatement) ?? null;
  }
  return Node.isStatement(indexed.declarationNode) ? indexed.declarationNode : null;
}

export function hasDefaultAliasExport(sourceFile: SourceFile, symbolName: string): boolean {
  for (const exportDecl of sourceFile.getExportDeclarations()) {
    if (exportDecl.hasModuleSpecifier()) {
      continue;
    }
    if (
      exportDecl
        .getNamedExports()
        .some((spec) => spec.getName() === symbolName && spec.getAliasNode()?.getText() === "default")
    ) {
      return true;
    }
  }
  return false;
}

function matchesStatementName(stmt: Statement, targetName: string): "none" | "function" | "namespace" | "other" {
  if (Node.isFunctionDeclaration(stmt)) {
    return stmt.getName() === targetName ? "function" : "none";
  }
  if (Node.isModuleDeclaration(stmt)) {
    return stmt.getName() === targetName ? "namespace" : "none";
  }
  if (
    Node.isInterfaceDeclaration(stmt) ||
    Node.isTypeAliasDeclaration(stmt) ||
    Node.isClassDeclaration(stmt) ||
    Node.isEnumDeclaration(stmt)
  ) {
    return stmt.getName() === targetName ? "other" : "none";
  }
  if (Node.isVariableStatement(stmt)) {
    const hasVar = stmt
      .getDeclarationList()
      .getDeclarations()
      .some((d) => d.getNameNode().getText() === targetName);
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
    if (match === "none") {
      continue;
    }
    sameNameCount += 1;
    if (match === "function") {
      functionSameNameCount += 1;
    } else if (match === "namespace") {
      hasNamespaceSameName = true;
    }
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

function checkDeclarationSupportMatrix(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  indexed: IndexedTsSymbol,
  statement: Statement,
): Result<SupportedMoveSymbolKind, RefactoringError> {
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
  if (!isSupportedMoveSymbolKind(indexed.kind)) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Symbol kind '${indexed.kind}' for '${indexed.name}' is not supported in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  if (Node.isFunctionDeclaration(statement) && (statement.isOverload() || statement.getOverloads().length > 0)) {
    return err({
      code: "UNSUPPORTED_FUNCTION_OVERLOAD",
      message: `Function '${indexed.name}' has overload signatures and is rejected in v1 moveSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  const mergeErr = checkSameNameDeclarations(sourceFile, sourcePath, indexed, statement);
  if (mergeErr !== null) {
    return err(mergeErr);
  }
  if (Node.isVariableStatement(statement)) {
    const varErr = checkVariableStatementShape(sourceFile, sourcePath, indexed, statement);
    if (varErr !== null) {
      return err(varErr);
    }
  }
  return ok(indexed.kind);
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

export function checkMoveSymbolSupport(
  input: SupportCheckInput,
): Result<CheckedMoveCandidate, RefactoringError> {
  const sourceInfo = resolveTopLevelSourceSymbol(input);
  if (!sourceInfo.ok) {
    return sourceInfo;
  }
  const { indexed, sourceFile, sourceFingerprint, statement } = sourceInfo.value;

  const kindResult = checkDeclarationSupportMatrix(sourceFile, indexed.file, indexed, statement);
  if (!kindResult.ok) {
    return kindResult;
  }

  const targetResult = validateTargetPathAndConflicts(
    input.managedProject,
    indexed.file,
    indexed.symbolId,
    indexed.name,
    input.targetPath,
  );
  if (!targetResult.ok) {
    return targetResult;
  }

  const semanticResult = runSemanticGuards({
    sourceFile,
    sourcePath: indexed.file,
    symbolId: indexed.symbolId,
    symbolName: indexed.name,
    statement,
    typeChecker: input.managedProject.getTypeChecker(),
  });
  if (!semanticResult.ok) {
    return semanticResult;
  }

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
  });
}
