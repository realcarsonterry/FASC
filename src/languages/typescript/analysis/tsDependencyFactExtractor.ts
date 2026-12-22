import { Node, SyntaxKind } from "ts-morph";
import type {
  CallExpression,
  ExportDeclaration,
  ImportDeclaration,
  ImportEqualsDeclaration,
  SourceFile,
} from "ts-morph";
import type {
  ImportDetail,
  ImportForm,
  RawAnalyzedFileFact,
  RawDependencyEdgeKind,
  RawFileDependencyFact,
  UnifiedSourcePosition,
} from "../../contracts/public.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import {
  computeRelativeImportDepth,
  createTsModuleResolutionContext,
  extractStaticStringLiteralArg,
  isSideEffectCallExpression,
  isUnshadowedGlobalRequire,
  resolveTsModuleSpecifierTarget,
} from "./tsModuleSpecifierResolver.js";
import type { TsModuleResolutionContext } from "./tsModuleSpecifierResolver.js";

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

function getNodePosition(sourceFile: SourceFile, node: Node): UnifiedSourcePosition {
  const { line, column } = sourceFile.getLineAndColumnAtPos(node.getStart());
  return { line, column };
}

function buildImportDetail(
  form: ImportForm,
  sideEffectOnly: boolean,
  specifier: string,
  position: UnifiedSourcePosition,
): ImportDetail {
  const relativeDepth = computeRelativeImportDepth(specifier);
  return {
    form,
    sideEffectOnly,
    ...(relativeDepth !== undefined ? { relativeDepth } : {}),
    position,
  };
}

function isImportSideEffectOnly(declaration: ImportDeclaration): boolean {
  if (declaration.isTypeOnly()) {
    return false;
  }
  const clause = declaration.getImportClause();
  if (clause === undefined) {
    return true;
  }
  return (
    declaration.getDefaultImport() === undefined &&
    declaration.getNamespaceImport() === undefined &&
    declaration.getNamedImports().length === 0
  );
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

function addResolvedSpecifierEdge(params: {
  readonly managedProject: ManagedTsProject;
  readonly sourceFile: SourceFile;
  readonly from: WorkspacePath;
  readonly specifier: string;
  readonly astTargetFile: SourceFile | undefined;
  readonly kind: RawDependencyEdgeKind;
  readonly detail: ImportDetail;
  readonly resolutionContext: TsModuleResolutionContext;
  readonly edges: RawFileDependencyFact[];
}): void {
  const resolved = resolveTsModuleSpecifierTarget(
    params.managedProject,
    params.sourceFile,
    params.specifier,
    params.astTargetFile,
    params.resolutionContext,
  );
  if (resolved.kind === "workspace") {
    params.edges.push({
      from: params.from,
      to: resolved.workspacePath,
      kind: params.kind,
      detail: params.detail,
    });
  }
}

function resolveImportEqualsSpecifier(declaration: ImportEqualsDeclaration): string | null {
  const moduleRef = declaration.getModuleReference();
  if (!Node.isExternalModuleReference(moduleRef)) {
    return null;
  }
  const expr = moduleRef.getExpression();
  if (expr !== undefined && (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr))) {
    return expr.getLiteralText();
  }
  return null;
}

function collectImportEqualsEdges(
  managedProject: ManagedTsProject,
  sourceFile: SourceFile,
  from: WorkspacePath,
  declarations: readonly ImportEqualsDeclaration[],
  resolutionContext: TsModuleResolutionContext,
  edges: RawFileDependencyFact[],
): void {
  for (const declaration of declarations) {
    const specifier = resolveImportEqualsSpecifier(declaration);
    if (specifier === null) {
      continue;
    }
    addResolvedSpecifierEdge({
      managedProject,
      sourceFile,
      from,
      specifier,
      astTargetFile: declaration.getExternalModuleReferenceSourceFile(),
      kind: "runtime",
      detail: buildImportDetail("require", false, specifier, getNodePosition(sourceFile, declaration)),
      resolutionContext,
      edges,
    });
  }
}

function resolveDynamicImportAstFile(callExpr: CallExpression): SourceFile | undefined {
  const firstArg = callExpr.getArguments()[0];
  if (firstArg === undefined) {
    return undefined;
  }
  const declaration = firstArg.getSymbol()?.getValueDeclaration();
  return declaration !== undefined && Node.isSourceFile(declaration) ? declaration : undefined;
}

function collectCallExpressionEdges(
  managedProject: ManagedTsProject,
  sourceFile: SourceFile,
  from: WorkspacePath,
  resolutionContext: TsModuleResolutionContext,
  edges: RawFileDependencyFact[],
): void {
  for (const callExpr of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const isDynamicImport = callExpr.getExpression().getKind() === SyntaxKind.ImportKeyword;
    const isRequireCall = !isDynamicImport && isUnshadowedGlobalRequire(callExpr);
    if (!isDynamicImport && !isRequireCall) {
      continue;
    }
    const specifier = extractStaticStringLiteralArg(callExpr);
    if (specifier === null) {
      continue;
    }
    const form: ImportForm = isDynamicImport ? "dynamic" : "require";
    addResolvedSpecifierEdge({
      managedProject,
      sourceFile,
      from,
      specifier,
      astTargetFile: isDynamicImport ? resolveDynamicImportAstFile(callExpr) : undefined,
      kind: "runtime",
      detail: buildImportDetail(
        form,
        isSideEffectCallExpression(callExpr),
        specifier,
        getNodePosition(sourceFile, callExpr),
      ),
      resolutionContext,
      edges,
    });
  }
}

const DYNAMIC_OR_REQUIRE_RE = /\b(?:import|require)\s*\(/;

function collectFileEdges(
  managedProject: ManagedTsProject,
  from: WorkspacePath,
  sourceFile: SourceFile,
  fullText: string,
  resolutionContext: TsModuleResolutionContext,
  edges: RawFileDependencyFact[],
): void {
  for (const declaration of sourceFile.getImportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    addResolvedSpecifierEdge({
      managedProject,
      sourceFile,
      from,
      specifier,
      astTargetFile: declaration.getModuleSpecifierSourceFile(),
      kind: classifyImportDeclaration(declaration),
      detail: buildImportDetail(
        "static",
        isImportSideEffectOnly(declaration),
        specifier,
        getNodePosition(sourceFile, declaration),
      ),
      resolutionContext,
      edges,
    });
  }

  for (const declaration of sourceFile.getExportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (specifier !== undefined) {
      addResolvedSpecifierEdge({
        managedProject,
        sourceFile,
        from,
        specifier,
        astTargetFile: declaration.getModuleSpecifierSourceFile(),
        kind: classifyExportDeclaration(declaration),
        detail: buildImportDetail(
          "re-export",
          false,
          specifier,
          getNodePosition(sourceFile, declaration),
        ),
        resolutionContext,
        edges,
      });
    }
  }

  if (DYNAMIC_OR_REQUIRE_RE.test(fullText)) {
    collectImportEqualsEdges(
      managedProject,
      sourceFile,
      from,
      sourceFile.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration),
      resolutionContext,
      edges,
    );
    collectCallExpressionEdges(managedProject, sourceFile, from, resolutionContext, edges);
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
  const workspaceFiles = managedProject.getWorkspaceSourceFiles();
  const firstFile = workspaceFiles[0];
  if (firstFile === undefined) {
    return { files, dependencies };
  }
  const resolutionContext = createTsModuleResolutionContext(firstFile.sourceFile.getProject());

  for (const { workspacePath, sourceFile } of workspaceFiles) {
    const fullText = sourceFile.getFullText();
    files.push({
      path: workspacePath,
      effectiveLines: countEffectiveSourceLines(fullText),
      isTestFile: isTsTestWorkspacePath(workspacePath),
    });
    collectFileEdges(managedProject, workspacePath, sourceFile, fullText, resolutionContext, dependencies);
  }

  return { files, dependencies };
}
