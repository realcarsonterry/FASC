import { ts } from "ts-morph";
import type { SourceFile } from "ts-morph";
import type { UnifiedFileComplexityMetrics } from "../../contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";

function isFunctionLikeNode(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

function isLogicalBranchOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

function isBranchPoint(node: ts.Node): boolean {
  if (
    ts.isIfStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isCaseClause(node) ||
    ts.isCatchClause(node) ||
    ts.isConditionalExpression(node)
  ) {
    return true;
  }
  return ts.isBinaryExpression(node) && isLogicalBranchOperator(node.operatorToken.kind);
}

function resolveFunctionName(node: ts.Node, compilerSf: ts.SourceFile): string {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    node.name !== undefined
  ) {
    return node.name.getText(compilerSf);
  }
  if (ts.isConstructorDeclaration(node)) {
    return "constructor";
  }
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) {
    return parent.name.getText(compilerSf);
  }
  return "<anonymous>";
}

export function collectEffectiveCodeLines(compilerSf: ts.SourceFile): ReadonlySet<number> {
  const codeLines = new Set<number>();

  const visitLeafTokens = (node: ts.Node): void => {
    const children = node.getChildren(compilerSf);
    if (children.length === 0) {
      if (node.kind === ts.SyntaxKind.EndOfFileToken) {
        return;
      }
      const start = node.getStart(compilerSf);
      if (node.end <= start) {
        return;
      }
      const startLine = compilerSf.getLineAndCharacterOfPosition(start).line + 1;
      const endLine = compilerSf.getLineAndCharacterOfPosition(node.end - 1).line + 1;
      for (let line = startLine; line <= endLine; line += 1) {
        codeLines.add(line);
      }
      return;
    }
    for (const child of children) {
      visitLeafTokens(child);
    }
  };

  visitLeafTokens(compilerSf);
  return codeLines;
}

export function countLinesInRange(
  effectiveLines: ReadonlySet<number>,
  startLine: number,
  endLine: number,
): number {
  let count = 0;
  for (let line = startLine; line <= endLine; line += 1) {
    if (effectiveLines.has(line)) {
      count += 1;
    }
  }
  return count;
}

function computeFunctionCyclomaticComplexity(fnNode: ts.Node): number {
  let complexity = 1;

  const visit = (node: ts.Node): void => {
    if (node !== fnNode && isFunctionLikeNode(node)) {
      return;
    }
    if (node !== fnNode && isBranchPoint(node)) {
      complexity += 1;
    }
    ts.forEachChild(node, visit);
  };

  ts.forEachChild(fnNode, visit);
  return complexity;
}

export function measureNodeMaxComplexity(rootNode: ts.Node): number {
  let maxComplexity = isFunctionLikeNode(rootNode)
    ? computeFunctionCyclomaticComplexity(rootNode)
    : 1;
  const walk = (node: ts.Node): void => {
    if (isFunctionLikeNode(node)) {
      maxComplexity = Math.max(maxComplexity, computeFunctionCyclomaticComplexity(node));
    }
    ts.forEachChild(node, walk);
  };
  ts.forEachChild(rootNode, walk);
  return maxComplexity;
}

interface FunctionStatsAccumulator {
  maxFunctionLines: number;
  maxFunctionLinesName: string | null;
  maxFunctionLinesLine: number | null;
  maxCyclomaticComplexity: number;
  maxComplexityFunctionName: string | null;
  maxComplexityFunctionLine: number | null;
}

export function measureTsFileComplexity(
  file: WorkspacePath,
  sourceFile: SourceFile,
): UnifiedFileComplexityMetrics {
  const compilerSf = sourceFile.compilerNode;
  const effectiveLineSet = collectEffectiveCodeLines(compilerSf);
  const acc: FunctionStatsAccumulator = {
    maxFunctionLines: 0,
    maxFunctionLinesName: null,
    maxFunctionLinesLine: null,
    maxCyclomaticComplexity: 0,
    maxComplexityFunctionName: null,
    maxComplexityFunctionLine: null,
  };

  const inspectFunctions = (node: ts.Node): void => {
    if (isFunctionLikeNode(node)) {
      const start = node.getStart(compilerSf);
      const startLine = compilerSf.getLineAndCharacterOfPosition(start).line + 1;
      const endLine =
        compilerSf.getLineAndCharacterOfPosition(Math.max(start, node.end - 1)).line + 1;
      const fnLines = countLinesInRange(effectiveLineSet, startLine, endLine);
      const fnComplexity = computeFunctionCyclomaticComplexity(node);
      const fnName = resolveFunctionName(node, compilerSf);

      if (fnLines > acc.maxFunctionLines) {
        acc.maxFunctionLines = fnLines;
        acc.maxFunctionLinesName = fnName;
        acc.maxFunctionLinesLine = startLine;
      }
      if (fnComplexity > acc.maxCyclomaticComplexity) {
        acc.maxCyclomaticComplexity = fnComplexity;
        acc.maxComplexityFunctionName = fnName;
        acc.maxComplexityFunctionLine = startLine;
      }
    }
    ts.forEachChild(node, inspectFunctions);
  };

  ts.forEachChild(compilerSf, inspectFunctions);

  return {
    file,
    effectiveLines: effectiveLineSet.size,
    maxFunctionLines: acc.maxFunctionLines,
    maxFunctionLinesName: acc.maxFunctionLinesName,
    maxFunctionLinesLine: acc.maxFunctionLinesLine,
    maxCyclomaticComplexity: acc.maxCyclomaticComplexity,
    maxComplexityFunctionName: acc.maxComplexityFunctionName,
    maxComplexityFunctionLine: acc.maxComplexityFunctionLine,
  };
}
