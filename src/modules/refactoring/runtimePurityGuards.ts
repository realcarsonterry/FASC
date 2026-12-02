import { Node, SyntaxKind } from "ts-morph";
import type {
  CallExpression,
  Expression,
  Identifier,
  SourceFile,
  Statement,
  TypeChecker,
} from "ts-morph";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  RefactoringError,
  RefactoringSourcePosition,
} from "./domain/refactoringTypes.js";

export const ASSIGNMENT_OPERATOR_KINDS = new Set<SyntaxKind>([
  SyntaxKind.EqualsToken,
  SyntaxKind.PlusEqualsToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.PercentEqualsToken,
  SyntaxKind.LessThanLessThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  SyntaxKind.AmpersandEqualsToken,
  SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

const POSITION_SENSITIVE_IDENTIFIERS = new Set(["__dirname", "__filename"]);

const TOP_LEVEL_SIDE_EFFECT_STATEMENT_KINDS = new Set<SyntaxKind>([
  SyntaxKind.ExpressionStatement,
  SyntaxKind.IfStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.SwitchStatement,
  SyntaxKind.TryStatement,
  SyntaxKind.ThrowStatement,
  SyntaxKind.WithStatement,
  SyntaxKind.DebuggerStatement,
]);

const NAME_PROPERTY_PARENT_KINDS = new Set<SyntaxKind>([
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.PropertyAssignment,
  SyntaxKind.PropertySignature,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.MethodSignature,
  SyntaxKind.Parameter,
  SyntaxKind.TypeParameter,
]);

export function getNodePosition(sourceFile: SourceFile, node: Node): RefactoringSourcePosition {
  const { line, column } = sourceFile.getLineAndColumnAtPos(node.getStart());
  return { line, column };
}

export function isInsideNode(candidate: Node, container: Node): boolean {
  return (
    candidate.getSourceFile() === container.getSourceFile() &&
    candidate.getStart() >= container.getStart() &&
    candidate.getEnd() <= container.getEnd()
  );
}

export function isNonReferenceIdentifier(id: Identifier): boolean {
  const parent = id.getParent();
  if (parent === undefined) {
    return true;
  }
  if (NAME_PROPERTY_PARENT_KINDS.has(parent.getKind())) {
    const namedParent = parent as { getNameNode?: () => Node | undefined };
    if (namedParent.getNameNode?.() === id) {
      return true;
    }
  }
  if (Node.isBindingElement(parent) && parent.getPropertyNameNode() === id) {
    return true;
  }
  return Node.isQualifiedName(parent) && parent.getRight() === id;
}

function hasEnclosingAsyncFunction(node: Node, stopAt: Node): boolean {
  let current: Node | undefined = node.getParent();
  while (current !== undefined && current !== stopAt.getParent()) {
    if (
      Node.isFunctionDeclaration(current) ||
      Node.isFunctionExpression(current) ||
      Node.isArrowFunction(current) ||
      Node.isMethodDeclaration(current)
    ) {
      return current.isAsync();
    }
    current = current.getParent();
  }
  return false;
}

function isGlobalOrUnbound(typeChecker: TypeChecker, id: Identifier, stopAt: Node): boolean {
  const symbol = typeChecker.getSymbolAtLocation(id);
  if (symbol === undefined) {
    return true;
  }
  return !symbol.getDeclarations().some((decl) => isInsideNode(decl, stopAt));
}

function checkRuntimeSensitiveCall(
  call: CallExpression,
  typeChecker: TypeChecker,
  statement: Statement,
): string | null {
  const expr = call.getExpression();
  if (expr.getKind() === SyntaxKind.ImportKeyword) {
    return "Dynamic import() is position/runtime sensitive and blocked in v1.";
  }
  if (Node.isIdentifier(expr) && isGlobalOrUnbound(typeChecker, expr, statement)) {
    const name = expr.getText();
    if (name === "require") {
      return "require() is runtime/position sensitive and blocked in v1.";
    }
    if (name === "eval") {
      return "eval() is dynamic/runtime sensitive and blocked in v1.";
    }
    if (name === "Function") {
      return "Function() constructor is dynamic/runtime sensitive and blocked in v1.";
    }
  }
  if (Node.isPropertyAccessExpression(expr)) {
    const target = expr.getExpression();
    if (Node.isIdentifier(target) && target.getText() === "require" && isGlobalOrUnbound(typeChecker, target, statement)) {
      return "require.* access is runtime/position sensitive and blocked in v1.";
    }
  }
  return null;
}

function checkDecoratorsAndMeta(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  statement: Statement,
): RefactoringError | null {
  const decorator = statement.getDescendantsOfKind(SyntaxKind.Decorator)[0];
  if (decorator !== undefined) {
    return {
      code: "UNSUPPORTED_DECORATOR",
      message: "Decorated declarations are not supported in v1 moveSymbol.",
      evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, decorator) },
    };
  }
  for (const meta of statement.getDescendantsOfKind(SyntaxKind.MetaProperty)) {
    if (meta.getKeywordToken() === SyntaxKind.ImportKeyword) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: "import.meta depends on module location and is blocked in v1 moveSymbol.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, meta) },
      };
    }
  }
  for (const awaitExpr of statement.getDescendantsOfKind(SyntaxKind.AwaitExpression)) {
    if (!hasEnclosingAsyncFunction(awaitExpr, statement)) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: "Top-level await is position/runtime sensitive and blocked in v1 moveSymbol.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, awaitExpr) },
      };
    }
  }
  return null;
}

function checkDynamicCallsAndLocationIds(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  statement: Statement,
  typeChecker: TypeChecker,
): RefactoringError | null {
  for (const call of statement.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const reason = checkRuntimeSensitiveCall(call, typeChecker, statement);
    if (reason !== null) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: reason,
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, call) },
      };
    }
  }
  for (const newExpr of statement.getDescendantsOfKind(SyntaxKind.NewExpression)) {
    const expr = newExpr.getExpression();
    if (Node.isIdentifier(expr) && expr.getText() === "Function" && isGlobalOrUnbound(typeChecker, expr, statement)) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: "new Function() is dynamic/runtime sensitive and blocked in v1 moveSymbol.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, newExpr) },
      };
    }
  }
  for (const id of statement.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (!isNonReferenceIdentifier(id) && POSITION_SENSITIVE_IDENTIFIERS.has(id.getText()) && isGlobalOrUnbound(typeChecker, id, statement)) {
      return {
        code: "POSITION_SENSITIVE_SEMANTICS_BLOCKED",
        message: `'${id.getText()}' depends on module file location and is blocked in v1 moveSymbol.`,
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, id) },
      };
    }
  }
  return null;
}

function findImpureInitializerNode(expr: Expression): Node | null {
  if (Node.isArrowFunction(expr) || Node.isFunctionExpression(expr)) {
    return null;
  }
  if (Node.isCallExpression(expr) || Node.isNewExpression(expr) || Node.isAwaitExpression(expr)) {
    return expr;
  }
  if (Node.isBinaryExpression(expr) && ASSIGNMENT_OPERATOR_KINDS.has(expr.getOperatorToken().getKind())) {
    return expr;
  }
  for (const child of expr.getChildren()) {
    if (Node.isArrowFunction(child) || Node.isFunctionExpression(child)) {
      continue;
    }
    if (Node.isExpression(child)) {
      const nested = findImpureInitializerNode(child);
      if (nested !== null) {
        return nested;
      }
    }
  }
  return null;
}

function checkTopLevelSideEffects(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  statement: Statement,
): RefactoringError | null {
  if (Node.isVariableStatement(statement)) {
    const initializer = statement.getDeclarationList().getDeclarations()[0]?.getInitializer();
    if (initializer !== undefined) {
      const impure = findImpureInitializerNode(initializer);
      if (impure !== null) {
        return {
          code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
          message: "Top-level variable initializer executes runtime side effects and is blocked in v1.",
          evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, impure) },
        };
      }
    }
  }

  for (const stmt of sourceFile.getStatements()) {
    if (TOP_LEVEL_SIDE_EFFECT_STATEMENT_KINDS.has(stmt.getKind())) {
      return {
        code: "TOP_LEVEL_SIDE_EFFECT_BLOCKED",
        message: "Source file contains top-level side-effect statements; moving symbols out may alter module evaluation order.",
        evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, stmt) },
      };
    }
  }
  return null;
}

export function checkRuntimeAndSideEffectGuards(input: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly statement: Statement;
  readonly typeChecker: TypeChecker;
}): RefactoringError | null {
  const { sourceFile, sourcePath, symbolId, statement, typeChecker } = input;
  return (
    checkDecoratorsAndMeta(sourceFile, sourcePath, symbolId, statement) ??
    checkDynamicCallsAndLocationIds(sourceFile, sourcePath, symbolId, statement, typeChecker) ??
    checkTopLevelSideEffects(sourceFile, sourcePath, symbolId, statement)
  );
}
