import { Node, SyntaxKind } from "ts-morph";
import type { ClassDeclaration, MethodDeclaration, SourceFile } from "ts-morph";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { RefactoringError } from "../../contracts/public.js";
import { getNodePosition } from "./runtimePurityGuards.js";

function makeDynamicUsageError(
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
  node: Node,
  message: string,
): RefactoringError {
  return {
    code: "UNSAFE_DYNAMIC_USAGE",
    message,
    evidence: { symbolId, file: sourcePath, position: getNodePosition(sourceFile, node) },
  };
}

export function checkClassMethodExtractGuards(params: {
  readonly sourceFile: SourceFile;
  readonly sourcePath: WorkspacePath;
  readonly symbolId: string;
  readonly className: string;
  readonly classDecl: ClassDeclaration;
  readonly method: MethodDeclaration;
}): RefactoringError | null {
  const { sourceFile, sourcePath, symbolId, className, classDecl, method } = params;

  const classDecorator = classDecl.getDecorators()[0];
  if (classDecorator !== undefined) {
    return {
      code: "UNSUPPORTED_DECORATOR",
      message: `Decorated class '${className}' is rejected for stateless extraction.`,
      evidence: {
        symbolId,
        file: sourcePath,
        position: getNodePosition(sourceFile, classDecorator),
      },
    };
  }

  const methodDecorator = method.getDescendantsOfKind(SyntaxKind.Decorator)[0];
  if (methodDecorator !== undefined) {
    return {
      code: "UNSUPPORTED_DECORATOR",
      message: `Decorated method '${method.getName()}' on class '${className}' is rejected for stateless extraction.`,
      evidence: {
        symbolId,
        file: sourcePath,
        position: getNodePosition(sourceFile, methodDecorator),
      },
    };
  }

  if (method.isOverload() || method.getOverloads().length > 0) {
    return {
      code: "UNSUPPORTED_FUNCTION_OVERLOAD",
      message: `Overloaded method '${method.getName()}' on class '${className}' is unsupported for extractFunction.`,
      evidence: {
        symbolId,
        file: sourcePath,
        position: getNodePosition(sourceFile, method),
      },
    };
  }

  if (method.isGenerator()) {
    return {
      code: "UNSAFE_CONTROL_FLOW",
      message: `Generator method '${method.getName()}' is rejected for extractFunction.`,
      evidence: {
        symbolId,
        file: sourcePath,
        position: getNodePosition(sourceFile, method),
      },
    };
  }

  return null;
}

export function checkDynamicThisAccess(
  node: Node,
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
): RefactoringError | null {
  if (
    Node.isElementAccessExpression(node) &&
    node.getExpression().getKind() === SyntaxKind.ThisKeyword
  ) {
    return makeDynamicUsageError(
      sourceFile,
      sourcePath,
      symbolId,
      node,
      "Selection performs dynamic 'this[...]' property access, which is rejected for stateless extraction.",
    );
  }
  return null;
}

function isReflectAccess(node: Node): boolean {
  return (
    (Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) &&
    Node.isIdentifier(node.getExpression()) &&
    node.getExpression().getText() === "Reflect"
  );
}

function findDynamicCallReason(node: Node): string | null {
  if (Node.isNewExpression(node)) {
    const expr = node.getExpression();
    if (Node.isIdentifier(expr) && (expr.getText() === "Proxy" || expr.getText() === "Function")) {
      return `Selection constructs dynamic 'new ${expr.getText()}(...)', which is rejected for stateless extraction.`;
    }
    return null;
  }
  if (!Node.isCallExpression(node)) return null;
  const expr = node.getExpression();
  if (expr.getKind() === SyntaxKind.ImportKeyword) {
    return "Selection invokes dynamic 'import()', which is rejected for stateless extraction.";
  }
  if (
    Node.isPropertyAccessExpression(expr) &&
    Node.isIdentifier(expr.getExpression()) &&
    expr.getExpression().getText() === "Object" &&
    (expr.getName() === "defineProperty" || expr.getName() === "setPrototypeOf")
  ) {
    return `Selection invokes dynamic 'Object.${expr.getName()}', which is rejected for stateless extraction.`;
  }
  return null;
}

export function checkDynamicOrReflectiveNode(
  node: Node,
  sourceFile: SourceFile,
  sourcePath: WorkspacePath,
  symbolId: string,
): RefactoringError | null {
  if (isReflectAccess(node)) {
    return makeDynamicUsageError(
      sourceFile,
      sourcePath,
      symbolId,
      node,
      "Selection uses 'Reflect' dynamic reflection, which is rejected for stateless extraction.",
    );
  }
  const callReason = findDynamicCallReason(node);
  return callReason !== null
    ? makeDynamicUsageError(sourceFile, sourcePath, symbolId, node, callReason)
    : null;
}
