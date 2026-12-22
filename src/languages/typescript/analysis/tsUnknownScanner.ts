import { Node } from "ts-morph";
import type { CallExpression, NewExpression, SourceFile } from "ts-morph";
import type {
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
  UnifiedUnknownSeverity,
} from "../../contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { scanExplicitAnyPositions } from "./tsEscapeHatchScanner.js";
import {
  inspectTsDynamicLoaderCall,
  inspectTsUnresolvedImports,
} from "./tsImportUnknownScanner.js";
import type { DraftTsUnknown } from "./tsImportUnknownScanner.js";

const GLOBAL_RECEIVERS = new Set(["globalThis", "window", "self"]);

const SEVERITY_ORDER: Readonly<Record<UnifiedUnknownSeverity, number>> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

function getPosition(sourceFile: SourceFile, node: Node): UnifiedSourcePosition {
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

function isReflectPropertyAccess(expression: Node): boolean {
  if (!Node.isPropertyAccessExpression(expression)) {
    return false;
  }
  const receiver = expression.getExpression();
  return Node.isIdentifier(receiver) && receiver.getText() === "Reflect";
}

function inspectCallExpression(
  file: WorkspacePath,
  sourceFile: SourceFile,
  callExpr: CallExpression,
  findings: DraftTsUnknown[],
  managedProject?: ManagedTsProject,
): void {
  if (inspectTsDynamicLoaderCall(file, sourceFile, callExpr, findings, managedProject)) {
    return;
  }

  const expression = callExpr.getExpression();
  if (isReflectPropertyAccess(expression)) {
    findings.push({
      category: "metaprogramming",
      rawCategory: "ts_reflect_call",
      severity: "warning",
      file,
      position: getPosition(sourceFile, callExpr),
      reason: `Reflective call '${expression.getText()}(...)' inspects or invokes symbols dynamically at runtime.`,
      impact:
        "Static reference analysis cannot guarantee all reflective property/method lookups are captured.",
      suggestedAction:
        "Audit reflective access sites manually and obtain explicit approval before deleting or renaming symbols.",
    });
    return;
  }

  if (isGlobalTarget(expression, "eval")) {
    findings.push({
      category: "dynamic_execution",
      rawCategory: "eval_call",
      severity: "blocking",
      file,
      position: getPosition(sourceFile, callExpr),
      reason: "Direct eval() invocation executes dynamically constructed code.",
      impact:
        "Static AST analysis cannot track symbol references or runtime side effects inside evaluated strings.",
      suggestedAction:
        "Remove eval() or isolate it behind a manually verified boundary before refactoring.",
    });
    return;
  }

  if (isGlobalTarget(expression, "Function")) {
    findings.push({
      category: "dynamic_execution",
      rawCategory: "new_function",
      severity: "blocking",
      file,
      position: getPosition(sourceFile, callExpr),
      reason: "Function() invocation constructs executable code dynamically at runtime.",
      impact:
        "Static AST analysis cannot verify symbol references or behavior inside generated functions.",
      suggestedAction:
        "Replace dynamic Function() construction with static functions or manually review before refactoring.",
    });
  }
}

function inspectNewExpression(
  file: WorkspacePath,
  sourceFile: SourceFile,
  newExpr: NewExpression,
  findings: DraftTsUnknown[],
): void {
  const expr = newExpr.getExpression();
  if (isGlobalTarget(expr, "Proxy")) {
    findings.push({
      category: "metaprogramming",
      rawCategory: "ts_proxy_new",
      severity: "warning",
      file,
      position: getPosition(sourceFile, newExpr),
      reason: "new Proxy() intercepts property/call operations dynamically at runtime.",
      impact:
        "Static analysis cannot track dynamically trapped property accesses or side effects.",
      suggestedAction:
        "Inspect Proxy traps manually and obtain explicit approval before deleting or refactoring related modules.",
    });
    return;
  }
  if (!isGlobalTarget(expr, "Function")) {
    return;
  }
  findings.push({
    category: "dynamic_execution",
    rawCategory: "new_function",
    severity: "blocking",
    file,
    position: getPosition(sourceFile, newExpr),
    reason: "new Function() constructs executable code dynamically at runtime.",
    impact:
      "Static AST analysis cannot verify symbol references or behavior inside generated functions.",
    suggestedAction:
      "Replace new Function() with static functions or manually review before refactoring.",
  });
}

function inspectSourceFile(
  file: WorkspacePath,
  sourceFile: SourceFile,
  findings: DraftTsUnknown[],
  managedProject?: ManagedTsProject,
): void {
  inspectTsUnresolvedImports(file, sourceFile, findings, managedProject);

  for (const position of scanExplicitAnyPositions(sourceFile)) {
    findings.push({
      category: "type_bypass",
      rawCategory: "explicit_any",
      severity: "warning",
      file,
      position,
      reason: "Explicit 'any' type annotation weakens static type verification.",
      impact:
        "TypeScript typechecking may miss broken contracts or mismatched shapes after refactoring.",
      suggestedAction:
        "Narrow explicit 'any' to 'unknown' or a concrete interface before risky refactors.",
    });
  }

  sourceFile.forEachDescendant((node) => {
    if (Node.isCallExpression(node)) {
      inspectCallExpression(file, sourceFile, node, findings, managedProject);
      return;
    }
    if (Node.isNewExpression(node)) {
      inspectNewExpression(file, sourceFile, node, findings);
    }
  });
}

function finalizeUnknowns(drafts: readonly DraftTsUnknown[]): readonly UnifiedResidualUnknown[] {
  const sorted = [...drafts].sort((left, right) => {
    const fileCmp = compareWorkspacePaths(left.file, right.file);
    if (fileCmp !== 0) return fileCmp;
    if (left.position.line !== right.position.line) return left.position.line - right.position.line;
    if (left.position.column !== right.position.column) {
      return left.position.column - right.position.column;
    }
    if (left.rawCategory !== right.rawCategory) {
      return left.rawCategory < right.rawCategory ? -1 : 1;
    }
    const sevCmp = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    if (sevCmp !== 0) return sevCmp;
    return left.reason < right.reason ? -1 : left.reason > right.reason ? 1 : 0;
  });

  const keyCounts = new Map<string, number>();
  return sorted.map((finding) => {
    const baseKey = `${finding.rawCategory}:${finding.file}:${finding.position.line}:${finding.position.column}`;
    const occurrence = (keyCounts.get(baseKey) ?? 0) + 1;
    keyCounts.set(baseKey, occurrence);
    const id = occurrence === 1 ? baseKey : `${baseKey}#${occurrence}`;
    return {
      id,
      category: finding.category,
      rawCategory: finding.rawCategory,
      severity: finding.severity,
      file: finding.file,
      position: finding.position,
      reason: finding.reason,
      impact: finding.impact,
      suggestedAction: finding.suggestedAction,
    };
  });
}

export function scanTsFileUnknowns(
  file: WorkspacePath,
  sourceFile: SourceFile,
  managedProject?: ManagedTsProject,
): readonly UnifiedResidualUnknown[] {
  const drafts: DraftTsUnknown[] = [];
  inspectSourceFile(file, sourceFile, drafts, managedProject);
  return finalizeUnknowns(drafts);
}

export function scanTsProjectUnknowns(
  managedProject: ManagedTsProject,
): readonly UnifiedResidualUnknown[] {
  const drafts: DraftTsUnknown[] = [];
  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    inspectSourceFile(workspacePath, sourceFile, drafts, managedProject);
  }
  return finalizeUnknowns(drafts);
}
