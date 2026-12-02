import { Node, SyntaxKind } from "ts-morph";
import type { CallExpression, Identifier, SourceFile, Statement, TypeChecker } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type { IndexedTsSymbol } from "../../platform/ts-project/symbolRegistry.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  RefactoringError,
  SupportedRenameSymbolKind,
} from "./domain/refactoringTypes.js";
import { validateNewIdentifierName } from "./domain/renameValidation.js";
import { isSupportedRenameSymbolKind } from "./domain/supportMatrix.js";
import { getNodePosition, isInsideNode } from "./runtimePurityGuards.js";
import {
  checkSameNameDeclarations,
  hasDefaultAliasExport,
  resolveTopLevelSourceSymbol,
} from "./supportChecker.js";

export interface CheckedRenameCandidate {
  readonly indexedSymbol: IndexedTsSymbol;
  readonly symbolKind: SupportedRenameSymbolKind;
  readonly statement: Statement;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly sourceFingerprint: string;
  readonly newName: string;
}

export interface RenameSupportCheckInput {
  readonly managedProject: ManagedTsProject;
  readonly symbolId: string;
  readonly newName: string;
  readonly expectedSourceFingerprint?: string;
}

function isUnboundGlobal(typeChecker: TypeChecker, id: Identifier, stopAt: Node): boolean {
  const sym = typeChecker.getSymbolAtLocation(id);
  if (sym === undefined) {
    return true;
  }
  return !sym.getDeclarations().some((decl) => isInsideNode(decl, stopAt));
}

function checkDynamicCallExpression(
  call: CallExpression,
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  statement: Statement,
  typeChecker: TypeChecker,
): RefactoringError | null {
  const expr = call.getExpression();
  if (expr.getKind() === SyntaxKind.ImportKeyword) {
    const arg = call.getArguments()[0];
    const isStatic =
      arg !== undefined &&
      (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg));
    if (!isStatic) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: "Target declaration contains dynamic import(expr) and is blocked in v1 renameSymbol.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, call) },
      };
    }
    return null;
  }

  if (Node.isIdentifier(expr) && isUnboundGlobal(typeChecker, expr, statement)) {
    const name = expr.getText();
    if (name === "eval" || name === "Function") {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: `Target declaration invokes dynamic ${name}() and is blocked in v1 renameSymbol.`,
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, call) },
      };
    }
  }

  if (Node.isPropertyAccessExpression(expr)) {
    const target = expr.getExpression();
    if (
      Node.isIdentifier(target) &&
      target.getText() === "Reflect" &&
      isUnboundGlobal(typeChecker, target, statement)
    ) {
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: "Target declaration uses Reflect.* reflection and is blocked fail-closed in v1 renameSymbol.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, call) },
      };
    }
  }
  return null;
}

function checkStatementDynamicAccess(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  statement: Statement,
  typeChecker: TypeChecker,
): RefactoringError | null {
  for (const call of statement.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callErr = checkDynamicCallExpression(
      call,
      sourceFile,
      sourcePath,
      symbolId,
      statement,
      typeChecker,
    );
    if (callErr !== null) {
      return callErr;
    }
  }

  for (const newExpr of statement.getDescendantsOfKind(SyntaxKind.NewExpression)) {
    const expr = newExpr.getExpression();
    if (
      Node.isIdentifier(expr) &&
      expr.getText() === "Function" &&
      isUnboundGlobal(typeChecker, expr, statement)
    ) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: "Target declaration invokes new Function() and is blocked in v1 renameSymbol.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, newExpr) },
      };
    }
  }
  return null;
}

function isSafeNamespaceUsage(refNode: Node, nsIdentifier: Identifier): boolean {
  if (refNode === nsIdentifier) {
    return true;
  }
  const parent = refNode.getParent();
  if (parent === undefined) {
    return false;
  }
  if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === refNode) {
    return true;
  }
  if (Node.isQualifiedName(parent) && parent.getLeft() === refNode) {
    return true;
  }
  return (
    Node.isVariableDeclaration(parent) &&
    parent.getInitializer() === refNode &&
    Node.isObjectBindingPattern(parent.getNameNode())
  );
}

function checkConsumerNamespaceImports(
  managedProject: ManagedTsProject,
  consumerPath: WorkspacePath,
  consumerFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
): RefactoringError | null {
  for (const imp of consumerFile.getImportDeclarations()) {
    const resolved = imp.getModuleSpecifierSourceFile();
    const ns = imp.getNamespaceImport();
    if (
      resolved === undefined ||
      ns === undefined ||
      managedProject.resolveWorkspacePath(resolved) !== sourcePath
    ) {
      continue;
    }
    for (const refSym of managedProject.getLanguageService().findReferences(ns)) {
      for (const ref of refSym.getReferences()) {
        if (ref.getSourceFile() !== consumerFile) {
          continue;
        }
        const node = ref.getNode();
        if (!isSafeNamespaceUsage(node, ns)) {
          return {
            code: "UNSAFE_REFERENCE_PATTERN",
            message: `Consumer '${consumerPath}' accesses namespace '${ns.getText()}' dynamically or as a whole object, which is blocked fail-closed in v1 renameSymbol.`,
            evidence: {
              symbolId,
              file: consumerPath,
              position: getNodePosition(consumerFile, node),
            },
          };
        }
      }
    }
  }
  return null;
}

function checkUnsafeNamespaceConsumers(
  managedProject: ManagedTsProject,
  sourcePath: WorkspacePath,
  symbolId: string,
): RefactoringError | null {
  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    if (workspacePath === sourcePath) {
      continue;
    }
    for (const importEquals of sourceFile.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration)) {
      const moduleRef = importEquals.getModuleReference();
      const resolved = Node.isExternalModuleReference(moduleRef)
        ? importEquals.getExternalModuleReferenceSourceFile()
        : undefined;
      if (resolved !== undefined && managedProject.resolveWorkspacePath(resolved) === sourcePath) {
        return {
          code: "UNSAFE_REFERENCE_PATTERN",
          message: `Consumer '${workspacePath}' imports '${sourcePath}' via CommonJS import=require, which is blocked in v1 renameSymbol.`,
          evidence: {
            symbolId,
            file: workspacePath,
            position: getNodePosition(sourceFile, importEquals),
          },
        };
      }
    }
    const nsErr = checkConsumerNamespaceImports(
      managedProject,
      workspacePath,
      sourceFile,
      sourcePath,
      symbolId,
    );
    if (nsErr !== null) {
      return nsErr;
    }
  }
  return null;
}

function checkRenameDeclarationMatrix(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  indexed: IndexedTsSymbol,
  statement: Statement,
): Result<SupportedRenameSymbolKind, RefactoringError> {
  const position = getNodePosition(sourceFile, statement);
  if (sourceFile.isDeclarationFile() || (Node.isAmbientable(statement) && statement.hasDeclareKeyword())) {
    return err({
      code: "UNSUPPORTED_AMBIENT_DECLARATION",
      message: `Ambient/declaration symbol '${indexed.name}' is not supported in v1 renameSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  if (indexed.isDefaultExport || hasDefaultAliasExport(sourceFile, indexed.name)) {
    return err({
      code: "UNSUPPORTED_DEFAULT_EXPORT",
      message: `Default export '${indexed.name}' is not supported in v1 renameSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  if (!isSupportedRenameSymbolKind(indexed.kind)) {
    return err({
      code: "UNSUPPORTED_SYMBOL_KIND",
      message: `Symbol kind '${indexed.kind}' for '${indexed.name}' is not supported in v1 renameSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  if (Node.isFunctionDeclaration(statement) && (statement.isOverload() || statement.getOverloads().length > 0)) {
    return err({
      code: "UNSUPPORTED_FUNCTION_OVERLOAD",
      message: `Function '${indexed.name}' has overload signatures and is rejected in v1 renameSymbol.`,
      evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
    });
  }
  const mergeErr = checkSameNameDeclarations(sourceFile, sourcePath, indexed, statement);
  if (mergeErr !== null) {
    return err(mergeErr);
  }
  if (Node.isVariableStatement(statement)) {
    const declarations = statement.getDeclarationList().getDeclarations();
    const firstDecl = declarations[0];
    if (declarations.length !== 1 || firstDecl === undefined || !Node.isIdentifier(firstDecl.getNameNode())) {
      return err({
        code: "UNSUPPORTED_MULTI_DECLARATOR",
        message: `Variable '${indexed.name}' must be a single non-destructured declaration in v1 renameSymbol.`,
        evidence: { symbolId: indexed.symbolId, file: sourcePath, position },
      });
    }
  }
  return ok(indexed.kind);
}

export function checkRenameSymbolSupport(
  input: RenameSupportCheckInput,
): Result<CheckedRenameCandidate, RefactoringError> {
  const nameErr = validateNewIdentifierName(input.newName, input.symbolId);
  if (nameErr !== null) {
    return err(nameErr);
  }

  const sourceInfo = resolveTopLevelSourceSymbol({
    managedProject: input.managedProject,
    symbolId: input.symbolId,
    ...(input.expectedSourceFingerprint !== undefined
      ? { expectedSourceFingerprint: input.expectedSourceFingerprint }
      : {}),
  });
  if (!sourceInfo.ok) {
    return sourceInfo;
  }
  const { indexed, sourceFile, sourceFingerprint, statement } = sourceInfo.value;

  if (indexed.name === input.newName) {
    return err({
      code: "SAME_SYMBOL_NAME",
      message: `Symbol '${indexed.name}' already has the requested name '${input.newName}'.`,
      evidence: { symbolId: indexed.symbolId, file: indexed.file, position: indexed.position },
    });
  }

  const kindResult = checkRenameDeclarationMatrix(sourceFile, indexed.file, indexed, statement);
  if (!kindResult.ok) {
    return kindResult;
  }

  const dynamicErr = checkStatementDynamicAccess(
    sourceFile,
    indexed.file,
    indexed.symbolId,
    statement,
    input.managedProject.getTypeChecker(),
  );
  if (dynamicErr !== null) {
    return err(dynamicErr);
  }

  if (indexed.isExported) {
    const nsErr = checkUnsafeNamespaceConsumers(input.managedProject, indexed.file, indexed.symbolId);
    if (nsErr !== null) {
      return err(nsErr);
    }
  }

  return ok({
    indexedSymbol: indexed,
    symbolKind: kindResult.value,
    statement,
    sourceFile,
    sourcePath: indexed.file,
    sourceFingerprint,
    newName: input.newName,
  });
}
