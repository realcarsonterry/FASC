import { Node, SyntaxKind } from "ts-morph";
import type {
  CallExpression,
  ExportDeclaration,
  ImportDeclaration,
  ImportEqualsDeclaration,
  SourceFile,
} from "ts-morph";
import type {
  RawAnalyzedFileFact,
  RawDependencyEdgeKind,
  RawFileDependencyFact,
} from "../../contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";

const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/i;

interface LineScanState {
  inBlockComment: boolean;
}

function isTsTestWorkspacePath(filePath: WorkspacePath): boolean {
  const segments = filePath.toLowerCase().split("/");
  const base = segments[segments.length - 1] ?? "";
  return (
    TEST_FILE_RE.test(base) ||
    (segments.includes("__tests__") && /\.[cm]?[jt]sx?$/i.test(base))
  );
}

function stripCommentsFromLine(line: string, state: LineScanState): string {
  let result = "";
  let index = 0;

  while (index < line.length) {
    const ch = line[index];
    const next = line[index + 1];

    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      break;
    }
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      index += 2;
      continue;
    }
    result += ch ?? "";
    index += 1;
  }

  return result;
}

function countEffectiveSourceLines(sourceText: string): number {
  const lines = sourceText.split(/\r?\n/);
  const state: LineScanState = { inBlockComment: false };
  let count = 0;

  for (const line of lines) {
    if (stripCommentsFromLine(line, state).trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

function classifyImportDeclaration(declaration: ImportDeclaration): RawDependencyEdgeKind {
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

function classifyExportDeclaration(declaration: ExportDeclaration): RawDependencyEdgeKind {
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
  kind: RawDependencyEdgeKind,
  edges: RawFileDependencyFact[],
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
  edges: RawFileDependencyFact[],
): void {
  for (const declaration of declarations) {
    if (
      declaration.isExternalModuleReferenceRelative() ||
      Node.isExternalModuleReference(declaration.getModuleReference())
    ) {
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
  edges: RawFileDependencyFact[],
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

  collectImportEqualsEdges(
    managedProject,
    from,
    sourceFile.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration),
    edges,
  );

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

export interface RawTsDependencyExtractionResult {
  readonly files: readonly RawAnalyzedFileFact[];
  readonly dependencies: readonly RawFileDependencyFact[];
}

export function extractTsDependencyFacts(
  managedProject: ManagedTsProject,
): RawTsDependencyExtractionResult {
  const files: RawAnalyzedFileFact[] = [];
  const dependencies: RawFileDependencyFact[] = [];

  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    files.push({
      path: workspacePath,
      effectiveLines: countEffectiveSourceLines(sourceFile.getFullText()),
      isTestFile: isTsTestWorkspacePath(workspacePath),
    });
    collectFileEdges(managedProject, workspacePath, sourceFile, dependencies);
  }

  return { files, dependencies };
}
