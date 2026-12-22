import { Node, SyntaxKind, ts } from "ts-morph";
import type { CallExpression, SourceFile } from "ts-morph";
import type {
  UnifiedSourcePosition,
  UnifiedUnknownCategory,
  UnifiedUnknownSeverity,
} from "../../contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import {
  extractStaticStringLiteralArg,
  isLikelyInternalTsSpecifier,
  isUnshadowedGlobalRequire,
  resolveTsModuleSpecifierTarget,
} from "./tsModuleSpecifierResolver.js";

export interface DraftTsUnknown {
  readonly category: UnifiedUnknownCategory;
  readonly rawCategory: string;
  readonly severity: UnifiedUnknownSeverity;
  readonly file: WorkspacePath;
  readonly position: UnifiedSourcePosition;
  readonly reason: string;
  readonly impact: string;
  readonly suggestedAction: string;
}

function getNodePosition(sourceFile: SourceFile, node: Node): UnifiedSourcePosition {
  const { line, column } = sourceFile.getLineAndColumnAtPos(node.getStart());
  return { line, column };
}

function isUnresolvedSpecifier(
  managedProject: ManagedTsProject | undefined,
  sourceFile: SourceFile,
  specifier: string,
  astTargetFile: SourceFile | undefined,
): boolean {
  if (specifier.startsWith("node:")) {
    return false;
  }
  if (managedProject !== undefined) {
    return (
      resolveTsModuleSpecifierTarget(managedProject, sourceFile, specifier, astTargetFile).kind ===
      "unresolved"
    );
  }
  if (astTargetFile !== undefined) {
    return false;
  }
  const resolved = ts.resolveModuleName(
    specifier,
    sourceFile.getFilePath(),
    sourceFile.getProject().getCompilerOptions(),
    ts.sys,
  );
  return resolved.resolvedModule === undefined;
}

function pushUnresolvedDynamicFinding(
  file: WorkspacePath,
  sourceFile: SourceFile,
  callExpr: CallExpression,
  specifier: string,
  kind: "import" | "require",
  findings: DraftTsUnknown[],
): void {
  const isImport = kind === "import";
  findings.push({
    category: "unresolved_import",
    rawCategory: isImport ? "unresolved_dynamic_import" : "unresolved_require",
    severity: "warning",
    file,
    position: getNodePosition(sourceFile, callExpr),
    reason: isImport
      ? `Dynamic import('${specifier}') could not be resolved within tsconfig scope.`
      : `require('${specifier}') could not be resolved within tsconfig scope.`,
    impact: isImport
      ? "Dynamic dependency edge for this literal specifier may be missing from the graph."
      : "CommonJS dependency edge for this literal specifier may be missing from the graph.",
    suggestedAction:
      "Verify tsconfig paths/moduleResolution and ensure the target file exists.",
  });
}

export function inspectTsDynamicLoaderCall(
  file: WorkspacePath,
  sourceFile: SourceFile,
  callExpr: CallExpression,
  findings: DraftTsUnknown[],
  managedProject?: ManagedTsProject,
): boolean {
  const expression = callExpr.getExpression();
  if (expression.getKind() === SyntaxKind.ImportKeyword) {
    const literalSpecifier = extractStaticStringLiteralArg(callExpr);
    if (literalSpecifier === null) {
      findings.push({
        category: "dynamic_import",
        rawCategory: "dynamic_import",
        severity: "blocking",
        file,
        position: getNodePosition(sourceFile, callExpr),
        reason: "Dynamic import() uses a non-literal specifier expression.",
        impact:
          "Static dependency graph and automated import rewrites cannot guarantee coverage of runtime-resolved targets.",
        suggestedAction:
          "Replace dynamic specifier with a static allowlist map or verify callers manually before moving files.",
      });
    } else if (
      managedProject !== undefined &&
      isLikelyInternalTsSpecifier(managedProject, literalSpecifier) &&
      isUnresolvedSpecifier(managedProject, sourceFile, literalSpecifier, undefined)
    ) {
      pushUnresolvedDynamicFinding(file, sourceFile, callExpr, literalSpecifier, "import", findings);
    }
    return true;
  }

  if (isUnshadowedGlobalRequire(callExpr)) {
    const literalSpecifier = extractStaticStringLiteralArg(callExpr);
    if (literalSpecifier === null) {
      findings.push({
        category: "dynamic_import",
        rawCategory: "dynamic_require",
        severity: "blocking",
        file,
        position: getNodePosition(sourceFile, callExpr),
        reason: "Dynamic require() uses a non-literal module specifier expression.",
        impact:
          "Static dependency graph cannot determine runtime-loaded targets for non-literal require().",
        suggestedAction:
          "Replace dynamic require() with static imports or obtain explicit human review before deleting/moving files.",
      });
    } else if (
      managedProject !== undefined &&
      isLikelyInternalTsSpecifier(managedProject, literalSpecifier) &&
      isUnresolvedSpecifier(managedProject, sourceFile, literalSpecifier, undefined)
    ) {
      pushUnresolvedDynamicFinding(file, sourceFile, callExpr, literalSpecifier, "require", findings);
    }
    return true;
  }

  return false;
}

export function inspectTsUnresolvedImports(
  file: WorkspacePath,
  sourceFile: SourceFile,
  findings: DraftTsUnknown[],
  managedProject?: ManagedTsProject,
): void {
  for (const declaration of sourceFile.getImportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (
      isUnresolvedSpecifier(
        managedProject,
        sourceFile,
        specifier,
        declaration.getModuleSpecifierSourceFile(),
      )
    ) {
      findings.push({
        category: "unresolved_import",
        rawCategory: "unresolved_import",
        severity: "warning",
        file,
        position: getNodePosition(sourceFile, declaration),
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
      isUnresolvedSpecifier(
        managedProject,
        sourceFile,
        specifier,
        declaration.getModuleSpecifierSourceFile(),
      )
    ) {
      findings.push({
        category: "unresolved_import",
        rawCategory: "unresolved_import",
        severity: "warning",
        file,
        position: getNodePosition(sourceFile, declaration),
        reason: `Re-export specifier '${specifier}' could not be resolved within tsconfig scope.`,
        impact: "Public export tracking and dependency graph edges may be incomplete.",
        suggestedAction:
          "Verify the re-export target path and tsconfig module resolution settings.",
      });
    }
  }
}
