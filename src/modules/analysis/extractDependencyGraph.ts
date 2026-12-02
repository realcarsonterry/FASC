import { Node, SyntaxKind } from "ts-morph";
import type {
  CallExpression,
  ExportDeclaration,
  ImportDeclaration,
  ImportEqualsDeclaration,
  SourceFile,
} from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import { computeDependencyGraphReport, countEffectiveLines } from "./domain/metrics.js";
import type { DependencyEdge, DependencyEdgeKind, DependencyGraphReport } from "./domain/types.js";

function classifyImportDeclaration(declaration: ImportDeclaration): DependencyEdgeKind {
  if (declaration.isTypeOnly()) {
    return "type-only";
  }
  if (
    declaration.getDefaultImport() !== undefined ||
    declaration.getNamespaceImport() !== undefined
  ) {
    return "runtime";
  }
  const namedImports = declaration.getNamedImports();
  if (namedImports.length > 0 && namedImports.every((specifier) => specifier.isTypeOnly())) {
    return "type-only";
  }
  return "runtime";
}

function classifyExportDeclaration(declaration: ExportDeclaration): DependencyEdgeKind {
  if (declaration.isTypeOnly()) {
    return "type-only";
  }
  const namedExports = declaration.getNamedExports();
  if (namedExports.length > 0 && namedExports.every((specifier) => specifier.isTypeOnly())) {
    return "type-only";
  }
  return "runtime";
}

function addResolvedEdge(
  managedProject: ManagedTsProject,
  from: WorkspacePath,
  targetSourceFile: SourceFile | undefined,
  kind: DependencyEdgeKind,
  edges: DependencyEdge[],
): void {
  if (targetSourceFile === undefined) {
    return;
  }
  const to = managedProject.resolveWorkspacePath(targetSourceFile);
  if (to !== null) {
    edges.push({ from, to, kind });
  }
}

function resolveStaticDynamicImport(callExpr: CallExpression): SourceFile | undefined {
  const firstArg = callExpr.getArguments()[0];
  if (
    firstArg === undefined ||
    (!Node.isStringLiteral(firstArg) && !Node.isNoSubstitutionTemplateLiteral(firstArg))
  ) {
    return undefined;
  }
  const declaration = firstArg.getSymbol()?.getValueDeclaration();
  return declaration !== undefined && Node.isSourceFile(declaration) ? declaration : undefined;
}

function collectImportEqualsEdges(
  managedProject: ManagedTsProject,
  from: WorkspacePath,
  declarations: readonly ImportEqualsDeclaration[],
  edges: DependencyEdge[],
): void {
  for (const declaration of declarations) {
    if (declaration.isExternalModuleReferenceRelative() || Node.isExternalModuleReference(declaration.getModuleReference())) {
      addResolvedEdge(
        managedProject,
        from,
        declaration.getExternalModuleReferenceSourceFile(),
        "runtime",
        edges,
      );
    }
  }
}

function collectFileEdges(
  managedProject: ManagedTsProject,
  from: WorkspacePath,
  sourceFile: SourceFile,
  edges: DependencyEdge[],
): void {
  for (const declaration of sourceFile.getImportDeclarations()) {
    addResolvedEdge(
      managedProject,
      from,
      declaration.getModuleSpecifierSourceFile(),
      classifyImportDeclaration(declaration),
      edges,
    );
  }

  for (const declaration of sourceFile.getExportDeclarations()) {
    if (declaration.hasModuleSpecifier()) {
      addResolvedEdge(
        managedProject,
        from,
        declaration.getModuleSpecifierSourceFile(),
        classifyExportDeclaration(declaration),
        edges,
      );
    }
  }

  const importEquals = sourceFile.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration);
  collectImportEqualsEdges(managedProject, from, importEquals, edges);

  for (const callExpr of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (callExpr.getExpression().getKind() === SyntaxKind.ImportKeyword) {
      addResolvedEdge(
        managedProject,
        from,
        resolveStaticDynamicImport(callExpr),
        "runtime",
        edges,
      );
    }
  }
}

export function extractDependencyGraph(managedProject: ManagedTsProject): DependencyGraphReport {
  const workspaceFiles = managedProject.getWorkspaceSourceFiles();
  const nodes: WorkspacePath[] = [];
  const edges: DependencyEdge[] = [];
  const effectiveLinesByFile = new Map<WorkspacePath, number>();

  for (const { workspacePath, sourceFile } of workspaceFiles) {
    nodes.push(workspacePath);
    effectiveLinesByFile.set(workspacePath, countEffectiveLines(sourceFile.getFullText()));
    collectFileEdges(managedProject, workspacePath, sourceFile, edges);
  }

  return computeDependencyGraphReport({
    nodes,
    edges,
    effectiveLinesByFile,
  });
}
