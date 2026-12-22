import { Node, SyntaxKind, ts } from "ts-morph";
import type { CallExpression, NewExpression, SourceFile } from "ts-morph";
import type {
  UnifiedResidualUnknown,
  UnifiedSourcePosition,
  UnifiedUnknownCategory,
  UnifiedUnknownSeverity,
} from "../../contracts/public.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { scanExplicitAnyPositions } from "./tsEscapeHatchScanner.js";

const GLOBAL_RECEIVERS = new Set(["globalThis", "window", "self"]);

interface DraftUnknown {
  readonly category: UnifiedUnknownCategory;
  readonly rawCategory: string;
  readonly severity: UnifiedUnknownSeverity;
  readonly file: WorkspacePath;
  readonly position: UnifiedSourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}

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

function isStaticStringArg(arg: Node | undefined): boolean {
  return (
    arg !== undefined &&
    (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))
  );
}

function isReflectPropertyAccess(expression: Node): boolean {
  if (!Node.isPropertyAccessExpression(expression)) {
    return false;
  }
  const receiver = expression.getExpression();
  return Node.isIdentifier(receiver) && receiver.getText() === "Reflect";
}

function inspectDynamicLoaderCall(
  file: WorkspacePath,
  sourceFile: SourceFile,
  callExpr: CallExpression,
  findings: DraftUnknown[],
): boolean {
  const expression = callExpr.getExpression();
  if (expression.getKind() === SyntaxKind.ImportKeyword) {
    if (!isStaticStringArg(callExpr.getArguments()[0])) {
      findings.push({
        category: "dynamic_import",
        rawCategory: "dynamic_import",
        severity: "blocking",
        file,
        position: getPosition(sourceFile, callExpr),
        reason: "Dynamic import() uses a non-literal specifier expression.",
        impact:
          "Static dependency graph and automated import rewrites cannot guarantee coverage of runtime-resolved targets.",
        suggestedAction:
          "Replace dynamic specifier with a static allowlist map or verify callers manually before moving files.",
      });
    }
    return true;
  }

  if (Node.isIdentifier(expression) && expression.getText() === "require") {
    if (!isStaticStringArg(callExpr.getArguments()[0])) {
      findings.push({
        category: "dynamic_import",
        rawCategory: "dynamic_require",
        severity: "blocking",
        file,
        position: getPosition(sourceFile, callExpr),
        reason: "Dynamic require() uses a non-literal module specifier expression.",
        impact:
          "Static dependency graph cannot determine runtime-loaded targets for non-literal require().",
        suggestedAction:
          "Replace dynamic require() with static imports or obtain explicit human review before deleting/moving files.",
      });
    }
    return true;
  }

  return false;
}

function inspectCallExpression(
  file: WorkspacePath,
  sourceFile: SourceFile,
  callExpr: CallExpression,
  findings: DraftUnknown[],
): void {
  if (inspectDynamicLoaderCall(file, sourceFile, callExpr, findings)) {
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
  findings: DraftUnknown[],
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

function isResolvedExternalLibrary(sourceFile: SourceFile, specifier: string): boolean {
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    return false;
  }
  const resolved = ts.resolveModuleName(
    specifier,
    sourceFile.getFilePath(),
    sourceFile.getProject().getCompilerOptions(),
    ts.sys,
  );
  return resolved.resolvedModule?.isExternalLibraryImport === true;
}

function inspectUnresolvedImports(
  file: WorkspacePath,
  sourceFile: SourceFile,
  findings: DraftUnknown[],
): void {
  for (const declaration of sourceFile.getImportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (
      !specifier.startsWith("node:") &&
      declaration.getModuleSpecifierSourceFile() === undefined &&
      !isResolvedExternalLibrary(sourceFile, specifier)
    ) {
      findings.push({
        category: "unresolved_import",
        rawCategory: "unresolved_import",
        severity: "warning",
        file,
        position: getPosition(sourceFile, declaration),
        reason: `Import specifier '${specifier}' could not be resolved within tsconfig scope.`,
        impact: "Dependency edges and symbol references for this import may be incomplete.",
        suggestedAction:
          "Verify tsconfig paths/moduleResolution and ensure dependencies or target files exist.",
      });
    }
  }

  for (const declaration of sourceFile.getExportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (
      specifier !== undefined &&
      !specifier.startsWith("node:") &&
      declaration.getModuleSpecifierSourceFile() === undefined &&
      !isResolvedExternalLibrary(sourceFile, specifier)
    ) {
      findings.push({
        category: "unresolved_import",
        rawCategory: "unresolved_import",
        severity: "warning",
        file,
        position: getPosition(sourceFile, declaration),
        reason: `Re-export specifier '${specifier}' could not be resolved within tsconfig scope.`,
        impact: "Public export tracking and dependency graph edges may be incomplete.",
        suggestedAction:
          "Verify the re-export target path and tsconfig module resolution settings.",
      });
    }
  }
}

function inspectSourceFile(
  file: WorkspacePath,
  sourceFile: SourceFile,
  findings: DraftUnknown[],
): void {
  inspectUnresolvedImports(file, sourceFile, findings);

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
      inspectCallExpression(file, sourceFile, node, findings);
      return;
    }
    if (Node.isNewExpression(node)) {
      inspectNewExpression(file, sourceFile, node, findings);
    }
  });
}

function finalizeUnknowns(drafts: readonly DraftUnknown[]): readonly UnifiedResidualUnknown[] {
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
): readonly UnifiedResidualUnknown[] {
  const drafts: DraftUnknown[] = [];
  inspectSourceFile(file, sourceFile, drafts);
  return finalizeUnknowns(drafts);
}

export function scanTsProjectUnknowns(
  managedProject: ManagedTsProject,
): readonly UnifiedResidualUnknown[] {
  const drafts: DraftUnknown[] = [];
  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    inspectSourceFile(workspacePath, sourceFile, drafts);
  }
  return finalizeUnknowns(drafts);
}
