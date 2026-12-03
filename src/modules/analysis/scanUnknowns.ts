import { Node, SyntaxKind } from "ts-morph";
import type { CallExpression, NewExpression, SourceFile } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { scanExplicitAnyPositions } from "./astEscapeHatchScanner.js";
import type { SourcePosition, UnknownScanReport } from "./domain/types.js";
import { buildUnknownScanReport } from "./domain/unknowns.js";
import type { RawUnknownFinding } from "./domain/unknowns.js";

const GLOBAL_RECEIVERS = new Set(["globalThis", "window", "self"]);

function getPosition(sourceFile: SourceFile, node: Node): SourcePosition {
  const { line, column } = sourceFile.getLineAndColumnAtPos(node.getStart());
  return { line, column };
}

function isGlobalTarget(expression: Node, expectedName: string): boolean {
  if (Node.isIdentifier(expression)) {
    return expression.getText() === expectedName;
  }
  if (Node.isPropertyAccessExpression(expression) && expression.getName() === expectedName) {
    const receiver = expression.getExpression();
    return Node.isIdentifier(receiver) && GLOBAL_RECEIVERS.has(receiver.getText());
  }
  return false;
}

function inspectCallExpression(
  file: WorkspacePath,
  sourceFile: SourceFile,
  callExpr: CallExpression,
  findings: RawUnknownFinding[],
): void {
  const expression = callExpr.getExpression();
  if (expression.getKind() === SyntaxKind.ImportKeyword) {
    const firstArg = callExpr.getArguments()[0];
    const isStaticLiteral =
      firstArg !== undefined &&
      (Node.isStringLiteral(firstArg) || Node.isNoSubstitutionTemplateLiteral(firstArg));
    if (!isStaticLiteral) {
      findings.push({
        category: "dynamic_import",
        severity: "blocking",
        file,
        position: getPosition(sourceFile, callExpr),
        reason: "Dynamic import() uses a non-literal specifier expression.",
        impact: "Static dependency graph and automated import rewrites cannot guarantee coverage of runtime-resolved targets.",
        suggestedAction: "Replace dynamic specifier with a static allowlist map or verify callers manually before moving files.",
      });
    }
    return;
  }

  if (isGlobalTarget(expression, "eval")) {
    findings.push({
      category: "eval_call",
      severity: "blocking",
      file,
      position: getPosition(sourceFile, callExpr),
      reason: "Direct eval() invocation executes dynamically constructed code.",
      impact: "Static AST analysis cannot track symbol references or runtime side effects inside evaluated strings.",
      suggestedAction: "Remove eval() or isolate it behind a manually verified boundary before refactoring.",
    });
    return;
  }

  if (isGlobalTarget(expression, "Function")) {
    findings.push({
      category: "new_function",
      severity: "blocking",
      file,
      position: getPosition(sourceFile, callExpr),
      reason: "Function() invocation constructs executable code dynamically at runtime.",
      impact: "Static AST analysis cannot verify symbol references or behavior inside generated functions.",
      suggestedAction: "Replace dynamic Function() construction with static functions or manually review before refactoring.",
    });
  }
}

function inspectNewExpression(
  file: WorkspacePath,
  sourceFile: SourceFile,
  newExpr: NewExpression,
  findings: RawUnknownFinding[],
): void {
  if (!isGlobalTarget(newExpr.getExpression(), "Function")) {
    return;
  }
  findings.push({
    category: "new_function",
    severity: "blocking",
    file,
    position: getPosition(sourceFile, newExpr),
    reason: "new Function() constructs executable code dynamically at runtime.",
    impact: "Static AST analysis cannot verify symbol references or behavior inside generated functions.",
    suggestedAction: "Replace new Function() with static functions or manually review before refactoring.",
  });
}

function inspectUnresolvedImports(
  file: WorkspacePath,
  sourceFile: SourceFile,
  findings: RawUnknownFinding[],
): void {
  for (const declaration of sourceFile.getImportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (!specifier.startsWith("node:") && declaration.getModuleSpecifierSourceFile() === undefined) {
      findings.push({
        category: "unresolved_import",
        severity: "warning",
        file,
        position: getPosition(sourceFile, declaration),
        reason: `Import specifier '${specifier}' could not be resolved within tsconfig scope.`,
        impact: "Dependency edges and symbol references for this import may be incomplete.",
        suggestedAction: "Verify tsconfig paths/moduleResolution and ensure dependencies or target files exist.",
      });
    }
  }

  for (const declaration of sourceFile.getExportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (
      specifier !== undefined &&
      !specifier.startsWith("node:") &&
      declaration.getModuleSpecifierSourceFile() === undefined
    ) {
      findings.push({
        category: "unresolved_import",
        severity: "warning",
        file,
        position: getPosition(sourceFile, declaration),
        reason: `Re-export specifier '${specifier}' could not be resolved within tsconfig scope.`,
        impact: "Public export tracking and dependency graph edges may be incomplete.",
        suggestedAction: "Verify the re-export target path and tsconfig module resolution settings.",
      });
    }
  }
}

function inspectSourceFile(
  file: WorkspacePath,
  sourceFile: SourceFile,
  findings: RawUnknownFinding[],
): void {
  inspectUnresolvedImports(file, sourceFile, findings);

  for (const position of scanExplicitAnyPositions(sourceFile)) {
    findings.push({
      category: "explicit_any",
      severity: "warning",
      file,
      position,
      reason: "Explicit 'any' type annotation weakens static type verification.",
      impact: "TypeScript typechecking may miss broken contracts or mismatched shapes after refactoring.",
      suggestedAction: "Narrow explicit 'any' to 'unknown' or a concrete interface before risky refactors.",
    });
  }

  sourceFile.forEachDescendant((node) => {
    if (Node.isCallExpression(node)) {
      inspectCallExpression(file, sourceFile, node, findings);
      return;
    }
    if (Node.isNewExpression(node)) {
      inspectNewExpression(file, sourceFile, node, findings);
    }
  });
}

export function scanFileUnknowns(
  file: WorkspacePath,
  sourceFile: SourceFile,
): UnknownScanReport {
  const findings: RawUnknownFinding[] = [];
  inspectSourceFile(file, sourceFile, findings);
  return buildUnknownScanReport(findings);
}

export function scanProjectUnknowns(managedProject: ManagedTsProject): UnknownScanReport {
  const findings: RawUnknownFinding[] = [];
  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    inspectSourceFile(workspacePath, sourceFile, findings);
  }
  return buildUnknownScanReport(findings);
}
