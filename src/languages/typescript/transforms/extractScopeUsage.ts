import { Node, SyntaxKind } from "ts-morph";
import type { Identifier, Symbol as MorphSymbol, TypeChecker } from "ts-morph";
import type { RefactoringError } from "../../contracts/public.js";
import type { ResolvedExtractRange } from "./extractRangeResolver.js";
import { validateNewIdentifierName } from "./renameValidation.js";
import { getNodePosition, isInsideNode } from "./runtimePurityGuards.js";

const ASSIGN_OPS = new Set<SyntaxKind>([
  SyntaxKind.EqualsToken,
  SyntaxKind.PlusEqualsToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.PercentEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
  SyntaxKind.LessThanLessThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  SyntaxKind.AmpersandEqualsToken,
  SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

const NON_VALUE_NAME_PARENTS = new Set<SyntaxKind>([
  SyntaxKind.PropertyAssignment,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.PropertySignature,
  SyntaxKind.MethodSignature,
  SyntaxKind.EnumMember,
  SyntaxKind.LabeledStatement,
  SyntaxKind.BreakStatement,
  SyntaxKind.ContinueStatement,
  SyntaxKind.BindingElement,
  SyntaxKind.VariableDeclaration,
  SyntaxKind.Parameter,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.ClassDeclaration,
]);

export interface SymbolUsageRecord {
  readonly symbol: MorphSymbol;
  readonly name: string;
  readonly declNode: Node;
  readonly scope: "selection_local" | "enclosing_local" | "outer_or_module";
  firstReadInSelection: Identifier | null;
  readInSelection: boolean;
  writtenInSelection: boolean;
  writtenInNestedClosure: boolean;
  readonly firstOrder: number;
}

export interface OutsideUsageInfo {
  readAfter: boolean;
  writtenAfter: boolean;
  usedBefore: boolean;
  capturedByOuterClosure: boolean;
}

function isFunctionBoundary(node: Node): boolean {
  return (
    Node.isFunctionDeclaration(node) ||
    Node.isFunctionExpression(node) ||
    Node.isArrowFunction(node) ||
    Node.isMethodDeclaration(node) ||
    Node.isGetAccessorDeclaration(node) ||
    Node.isSetAccessorDeclaration(node) ||
    Node.isConstructorDeclaration(node)
  );
}

function isInsideNestedClosure(node: Node, enclosingFn: Node): boolean {
  let cur: Node | undefined = node.getParent();
  while (cur !== undefined && cur !== enclosingFn) {
    if (isFunctionBoundary(cur)) return true;
    cur = cur.getParent();
  }
  return false;
}

function isValueVariableIdentifier(id: Identifier): boolean {
  const parent = id.getParent();
  if (parent === undefined) return false;
  if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) return false;
  if (NON_VALUE_NAME_PARENTS.has(parent.getKind()) && "getNameNode" in parent) {
    const named = parent as { getNameNode?: () => Node | undefined };
    if (named.getNameNode?.() === id) return false;
  }
  let cur: Node | undefined = parent;
  while (cur !== undefined) {
    const k = cur.getKind();
    if (
      Node.isTypeNode(cur) ||
      k === SyntaxKind.TypeAliasDeclaration ||
      k === SyntaxKind.InterfaceDeclaration ||
      k === SyntaxKind.TypeParameter
    ) {
      return false;
    }
    if (Node.isExpression(cur) || Node.isStatement(cur)) break;
    cur = cur.getParent();
  }
  return true;
}

function isDestructuringAssignmentTarget(node: Node): boolean {
  let cur: Node = node;
  let parent = cur.getParent();
  while (parent !== undefined) {
    if (
      Node.isArrayLiteralExpression(parent) ||
      Node.isObjectLiteralExpression(parent) ||
      Node.isShorthandPropertyAssignment(parent) ||
      Node.isSpreadElement(parent) ||
      Node.isSpreadAssignment(parent) ||
      (Node.isPropertyAssignment(parent) && parent.getInitializer() === cur)
    ) {
      cur = parent;
      parent = cur.getParent();
      continue;
    }
    return (
      Node.isBinaryExpression(parent) &&
      parent.getLeft() === cur &&
      parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    );
  }
  return false;
}

function isWriteReference(id: Identifier): boolean {
  const parent = id.getParent();
  if (parent === undefined) return false;
  if (Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) {
    const op = parent.getOperatorToken();
    return op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken;
  }
  if (
    Node.isBinaryExpression(parent) &&
    parent.getLeft() === id &&
    ASSIGN_OPS.has(parent.getOperatorToken().getKind())
  ) {
    return true;
  }
  if (Node.isForInStatement(parent) || Node.isForOfStatement(parent)) {
    return parent.getInitializer() === id;
  }
  return isDestructuringAssignmentTarget(id);
}

function isPureSimpleAssignmentWrite(id: Identifier): boolean {
  const parent = id.getParent();
  if (
    parent !== undefined &&
    Node.isBinaryExpression(parent) &&
    parent.getLeft() === id &&
    parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  ) {
    return true;
  }
  return isDestructuringAssignmentTarget(id);
}

function collectDeclaredNamesInNode(root: Node): ReadonlySet<string> {
  const names = new Set<string>();
  const addId = (node: Node | undefined): void => {
    if (node !== undefined && Node.isIdentifier(node)) names.add(node.getText());
  };
  for (const decl of root.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) addId(decl.getNameNode());
  for (const param of root.getDescendantsOfKind(SyntaxKind.Parameter)) addId(param.getNameNode());
  for (const fn of root.getDescendantsOfKind(SyntaxKind.FunctionDeclaration)) addId(fn.getNameNode());
  for (const cls of root.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) addId(cls.getNameNode());
  return names;
}

export function checkNewFunctionNameConflicts(
  range: ResolvedExtractRange,
  newFunctionName: string,
): RefactoringError | null {
  const nameErr = validateNewIdentifierName(newFunctionName, range.indexedSymbol.symbolId);
  if (nameErr !== null) return nameErr;

  const { sourceFile, sourcePath, indexedSymbol, functionNode, selectedStatements } = range;
  const hasTopLevel =
    sourceFile.getLocals().some((sym) => sym.getName() === newFunctionName) ||
    sourceFile.getImportDeclarations().some((imp) => {
      if (imp.getDefaultImport()?.getText() === newFunctionName) return true;
      if (imp.getNamespaceImport()?.getText() === newFunctionName) return true;
      return imp.getNamedImports().some((s) => (s.getAliasNode()?.getText() ?? s.getName()) === newFunctionName);
    });
  if (hasTopLevel) {
    return {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Top-level symbol '${newFunctionName}' already exists in '${sourcePath}'.`,
      evidence: { symbolId: indexedSymbol.symbolId, file: sourcePath },
    };
  }
  if (collectDeclaredNamesInNode(functionNode).has(newFunctionName) || range.containerName === newFunctionName) {
    return {
      code: "SYMBOL_NAME_CONFLICT",
      message: `Name '${newFunctionName}' collides with a binding in enclosing scope '${range.containerName}'.`,
      evidence: { symbolId: indexedSymbol.symbolId, file: sourcePath },
    };
  }
  for (const stmt of selectedStatements) {
    for (const id of stmt.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (isValueVariableIdentifier(id) && id.getText() === newFunctionName) {
        return {
          code: "SYMBOL_NAME_CONFLICT",
          message: `Name '${newFunctionName}' collides with identifier referenced inside the extracted statements.`,
          evidence: { symbolId: indexedSymbol.symbolId, file: sourcePath, position: getNodePosition(sourceFile, id) },
        };
      }
    }
  }
  return null;
}

function recordIdentifierUsage(params: {
  readonly id: Identifier;
  readonly range: ResolvedExtractRange;
  readonly typeChecker: TypeChecker;
  readonly selStart: number;
  readonly selEnd: number;
  readonly bySymbol: Map<MorphSymbol, SymbolUsageRecord>;
  readonly nextOrder: () => number;
}): void {
  const { id, range, typeChecker, selStart, selEnd, bySymbol, nextOrder } = params;
  if (!isValueVariableIdentifier(id)) return;
  const sym = typeChecker.getSymbolAtLocation(id);
  const decl = sym?.getDeclarations()[0];
  if (sym === undefined || decl === undefined) return;
  let rec = bySymbol.get(sym);
  if (rec === undefined) {
    const scope =
      decl.getStart() >= selStart && decl.getEnd() <= selEnd
        ? "selection_local"
        : isInsideNode(decl, range.functionNode)
          ? "enclosing_local"
          : "outer_or_module";
    rec = {
      symbol: sym,
      name: sym.getName(),
      declNode: decl,
      scope,
      firstReadInSelection: null,
      readInSelection: false,
      writtenInSelection: false,
      writtenInNestedClosure: false,
      firstOrder: nextOrder(),
    };
    bySymbol.set(sym, rec);
  }
  const isWrite = isWriteReference(id);
  if (!isWrite || !isPureSimpleAssignmentWrite(id)) {
    rec.readInSelection = true;
    if (rec.firstReadInSelection === null) rec.firstReadInSelection = id;
  }
  if (isWrite) {
    rec.writtenInSelection = true;
    if (isInsideNestedClosure(id, range.functionNode)) rec.writtenInNestedClosure = true;
  }
}

export function collectSelectionUsages(
  range: ResolvedExtractRange,
  typeChecker: TypeChecker,
): readonly SymbolUsageRecord[] {
  const selStart = range.selectedStatements[0]!.getStart();
  const selEnd = range.selectedStatements[range.selectedStatements.length - 1]!.getEnd();
  const bySymbol = new Map<MorphSymbol, SymbolUsageRecord>();
  let order = 0;
  const nextOrder = (): number => {
    const current = order;
    order += 1;
    return current;
  };
  for (const stmt of range.selectedStatements) {
    for (const id of stmt.getDescendantsOfKind(SyntaxKind.Identifier)) {
      recordIdentifierUsage({ id, range, typeChecker, selStart, selEnd, bySymbol, nextOrder });
    }
  }
  return [...bySymbol.values()].sort((a, b) => a.firstOrder - b.firstOrder);
}

export function scanOutsideSelectionUsage(
  range: ResolvedExtractRange,
  typeChecker: TypeChecker,
  targetSymbols: ReadonlySet<MorphSymbol>,
): ReadonlyMap<MorphSymbol, OutsideUsageInfo> {
  const selStart = range.selectedStatements[0]!.getStart();
  const selEnd = range.selectedStatements[range.selectedStatements.length - 1]!.getEnd();
  const result = new Map<MorphSymbol, OutsideUsageInfo>();
  for (const sym of targetSymbols) {
    result.set(sym, { readAfter: false, writtenAfter: false, usedBefore: false, capturedByOuterClosure: false });
  }
  if (targetSymbols.size === 0) return result;

  for (const id of range.body.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.getStart() >= selStart && id.getEnd() <= selEnd) continue;
    if (!isValueVariableIdentifier(id)) continue;
    const sym = typeChecker.getSymbolAtLocation(id);
    const entry = sym !== undefined ? result.get(sym) : undefined;
    if (entry === undefined) continue;
    if (id.getStart() < selStart) entry.usedBefore = true;
    else {
      if (isWriteReference(id)) entry.writtenAfter = true;
      if (!isWriteReference(id) || !isPureSimpleAssignmentWrite(id)) entry.readAfter = true;
    }
    if (isInsideNestedClosure(id, range.functionNode)) entry.capturedByOuterClosure = true;
  }
  return result;
}
