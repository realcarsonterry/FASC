import { Node, SyntaxKind } from "ts-morph";
import type {
  BreakStatement,
  ContinueStatement,
  ReturnStatement,
  SourceFile,
  Statement,
} from "ts-morph";
import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import { checkDynamicOrReflectiveNode, checkDynamicThisAccess } from "./extractClassGuards.js";
import { getNodePosition } from "./runtimePurityGuards.js";

export interface ControlFlowAnalysisResult {
  readonly returnStatements: readonly ReturnStatement[];
  readonly hasValueReturn: boolean;
}

function isNonArrowFunctionOrClass(node: Node): boolean {
  return (
    Node.isFunctionDeclaration(node) ||
    Node.isFunctionExpression(node) ||
    Node.isMethodDeclaration(node) ||
    Node.isGetAccessorDeclaration(node) ||
    Node.isSetAccessorDeclaration(node) ||
    Node.isConstructorDeclaration(node) ||
    Node.isClassDeclaration(node) ||
    Node.isClassExpression(node)
  );
}

function isAnyFunctionBoundary(node: Node): boolean {
  return isNonArrowFunctionOrClass(node) || Node.isArrowFunction(node);
}

function isLoopNode(node: Node): boolean {
  return (
    Node.isForStatement(node) ||
    Node.isForInStatement(node) ||
    Node.isForOfStatement(node) ||
    Node.isWhileStatement(node) ||
    Node.isDoStatement(node)
  );
}

function isJumpTargetInsideSelection(
  jump: BreakStatement | ContinueStatement,
  selectionStart: number,
  selectionEnd: number,
): boolean {
  const label = jump.getLabel()?.getText();
  const isContinue = Node.isContinueStatement(jump);
  let cur: Node | undefined = jump.getParent();
  while (cur !== undefined && cur.getStart() >= selectionStart && cur.getEnd() <= selectionEnd) {
    if (isAnyFunctionBoundary(cur)) return false;
    if (label !== undefined) {
      if (Node.isLabeledStatement(cur) && cur.getLabel().getText() === label) return true;
    } else if (isLoopNode(cur) || (!isContinue && Node.isSwitchStatement(cur))) {
      return true;
    }
    cur = cur.getParent();
  }
  return false;
}

function statementDefinitelyTerminates(stmt: Statement): boolean {
  if (Node.isReturnStatement(stmt) || Node.isThrowStatement(stmt)) return true;
  if (Node.isBlock(stmt)) return statementsDefinitelyTerminate(stmt.getStatements());
  if (Node.isIfStatement(stmt)) {
    const elseStmt = stmt.getElseStatement();
    return (
      elseStmt !== undefined &&
      statementDefinitelyTerminates(stmt.getThenStatement()) &&
      statementDefinitelyTerminates(elseStmt)
    );
  }
  if (Node.isSwitchStatement(stmt)) {
    const clauses = stmt.getCaseBlock().getClauses();
    if (!clauses.some((c) => Node.isDefaultClause(c))) return false;
    return clauses.every((c) => statementsDefinitelyTerminate(c.getStatements()));
  }
  if (Node.isTryStatement(stmt)) {
    const tryTerm = statementDefinitelyTerminates(stmt.getTryBlock());
    const catchClause = stmt.getCatchClause();
    const catchTerm = catchClause === undefined ? true : statementDefinitelyTerminates(catchClause.getBlock());
    const finallyBlock = stmt.getFinallyBlock();
    const finallyTerm = finallyBlock !== undefined && statementDefinitelyTerminates(finallyBlock);
    return finallyTerm || (tryTerm && catchTerm);
  }
  return false;
}

export function statementsDefinitelyTerminate(statements: readonly Statement[]): boolean {
  for (const stmt of statements) {
    if (statementDefinitelyTerminates(stmt)) return true;
  }
  return false;
}

function makeUnsafeError(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  node: Node,
  message: string,
): RefactoringError {
  return {
    code: "UNSAFE_CONTROL_FLOW",
    message,
    evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, node) },
  };
}

function checkLexicalBindingNode(
  node: Node,
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
): RefactoringError | null {
  const dynamicThisErr = checkDynamicThisAccess(node, sourceFile, sourcePath, symbolId);
  if (dynamicThisErr !== null) return dynamicThisErr;
  const kind = node.getKind();
  if (kind === SyntaxKind.ThisKeyword) {
    return makeUnsafeError(sourceFile, sourcePath, symbolId, node, "Selection references 'this', which changes binding when extracted to a standalone function.");
  }
  if (kind === SyntaxKind.SuperKeyword) {
    return makeUnsafeError(sourceFile, sourcePath, symbolId, node, "Selection references 'super', which cannot be extracted to a standalone function.");
  }
  if (Node.isMetaProperty(node)) {
    return makeUnsafeError(sourceFile, sourcePath, symbolId, node, `Selection uses '${node.getText()}', which changes semantics when extracted.`);
  }
  if (Node.isIdentifier(node) && node.getText() === "arguments") {
    const parent = node.getParent();
    const isPropKey =
      (parent !== undefined && Node.isPropertyAccessExpression(parent) && parent.getNameNode() === node) ||
      (parent !== undefined && Node.isPropertyAssignment(parent) && parent.getNameNode() === node);
    if (!isPropKey) {
      return makeUnsafeError(sourceFile, sourcePath, symbolId, node, "Selection references 'arguments', which changes binding when extracted to a standalone function.");
    }
  }
  return null;
}

function checkSameFunctionControlNode(params: {
  readonly node: Node;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly returns: ReturnStatement[];
}): RefactoringError | null {
  const { node, sourceFile, sourcePath, symbolId, selectionStart, selectionEnd, returns } = params;
  if (Node.isYieldExpression(node)) {
    return makeUnsafeError(sourceFile, sourcePath, symbolId, node, "Selection contains 'yield', which cannot be extracted into a regular function.");
  }
  if (Node.isAwaitExpression(node) || (Node.isForOfStatement(node) && node.isAwaited())) {
    return makeUnsafeError(sourceFile, sourcePath, symbolId, node, "Selection contains 'await', which alters async/exception scheduling when extracted.");
  }
  if (Node.isWithStatement(node) || Node.isDebuggerStatement(node)) {
    return makeUnsafeError(sourceFile, sourcePath, symbolId, node, `Selection contains '${node.getKindName()}', which is rejected for extractFunction.`);
  }
  if (Node.isCallExpression(node)) {
    const expr = node.getExpression();
    if (Node.isIdentifier(expr) && (expr.getText() === "eval" || expr.getText() === "Function")) {
      return makeUnsafeError(sourceFile, sourcePath, symbolId, node, `Selection invokes dynamic '${expr.getText()}()', which is rejected for extractFunction.`);
    }
  }
  if (Node.isBreakStatement(node) || Node.isContinueStatement(node)) {
    if (!isJumpTargetInsideSelection(node, selectionStart, selectionEnd)) {
      return makeUnsafeError(
        sourceFile,
        sourcePath,
        symbolId,
        node,
        `Selection contains cross-block '${node.getText()}' targeting a block outside the extracted range.`,
      );
    }
  }
  if (Node.isReturnStatement(node)) {
    returns.push(node);
  }
  return null;
}

function validateCollectedReturns(params: {
  readonly returns: readonly ReturnStatement[];
  readonly selectedStatements: readonly Statement[];
  readonly isAtTailOfBody: boolean;
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
}): Result<ControlFlowAnalysisResult, RefactoringError> {
  const { returns, selectedStatements, isAtTailOfBody, sourceFile, sourcePath, symbolId } = params;
  if (returns.length === 0) {
    return ok({ returnStatements: [], hasValueReturn: false });
  }
  const hasValue = returns.some((r) => r.getExpression() !== undefined);
  if (returns.some((r) => r.getExpression() === undefined)) {
    return err(
      makeUnsafeError(
        sourceFile,
        sourcePath,
        symbolId,
        returns[0]!,
        "Selection contains a bare 'return;' statement; extracting void early returns is rejected fail-closed.",
      ),
    );
  }
  if (!statementsDefinitelyTerminate(selectedStatements) || !isAtTailOfBody) {
    return err(
      makeUnsafeError(
        sourceFile,
        sourcePath,
        symbolId,
        returns[0]!,
        "Selection mixes early 'return' with normal fall-through or non-tail statements; extracting would change control flow.",
      ),
    );
  }
  return ok({ returnStatements: returns, hasValueReturn: hasValue });
}

export function analyzeExtractControlFlow(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly selectedStatements: readonly Statement[];
  readonly isAtTailOfBody: boolean;
}): Result<ControlFlowAnalysisResult, RefactoringError> {
  const { sourceFile, sourcePath, symbolId, selectedStatements, isAtTailOfBody } = params;
  const selectionStart = selectedStatements[0]!.getStart();
  const selectionEnd = selectedStatements[selectedStatements.length - 1]!.getEnd();
  const returns: ReturnStatement[] = [];
  let failure: RefactoringError | null = null;

  const walkLexical = (node: Node): void => {
    if (failure !== null) return;
    failure = checkLexicalBindingNode(node, sourceFile, sourcePath, symbolId);
    if (failure !== null) return;
    for (const child of node.getChildren()) {
      if (!isNonArrowFunctionOrClass(child)) walkLexical(child);
    }
  };

  const walkSameFn = (node: Node): void => {
    if (failure !== null) return;
    failure = checkSameFunctionControlNode({
      node,
      sourceFile,
      sourcePath,
      symbolId,
      selectionStart,
      selectionEnd,
      returns,
    });
    if (failure !== null) return;
    for (const child of node.getChildren()) {
      if (!isAnyFunctionBoundary(child)) walkSameFn(child);
    }
  };

  const walkDynamic = (node: Node): void => {
    if (failure !== null) return;
    failure = checkDynamicOrReflectiveNode(node, sourceFile, sourcePath, symbolId);
    if (failure !== null) return;
    for (const child of node.getChildren()) {
      walkDynamic(child);
    }
  };

  for (const stmt of selectedStatements) {
    walkLexical(stmt);
    if (failure !== null) return err(failure);
    walkDynamic(stmt);
    if (failure !== null) return err(failure);
    walkSameFn(stmt);
    if (failure !== null) return err(failure);
  }

  return validateCollectedReturns({
    returns,
    selectedStatements,
    isAtTailOfBody,
    sourceFile,
    sourcePath,
    symbolId,
  });
}
