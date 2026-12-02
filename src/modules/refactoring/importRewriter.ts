import { Project, ts } from "ts-morph";
import type { ImportDeclaration, SourceFile } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import {
  addOrMergeDefaultOrNamespaceImport,
  addOrMergeNamedImport,
  addOrMergeReExport,
  ensureExportedDeclarationText,
  extractDeclarationWithAttachedComments,
  hasRemainingIdentifierUsage,
  removeEmptyExportDeclaration,
  removeEmptyImportDeclaration,
  rewriteNamespaceMemberUsages,
} from "./astImportHelpers.js";
import type {
  MoveSymbolTransformPlan,
  PlannedImportUpdate,
} from "./domain/refactoringTypes.js";
import { buildRelativeModuleSpecifier } from "./movePlanner.js";
import type { CheckedMoveCandidate } from "./supportChecker.js";

export interface RewrittenFileOutput {
  readonly workspacePath: WorkspacePath;
  readonly content: string;
}

function resolveImportSpecifierForTarget(
  managedProject: ManagedTsProject,
  importDecl: ImportDeclaration,
  targetPath: WorkspacePath,
  plan: MoveSymbolTransformPlan,
): string | null {
  const resolved = importDecl.getModuleSpecifierSourceFile();
  if (resolved !== undefined) {
    const depPath = managedProject.resolveWorkspacePath(resolved);
    if (depPath === targetPath) {
      return null;
    }
    if (depPath !== null) {
      return buildRelativeModuleSpecifier(targetPath, depPath, plan.importExtensionStyle);
    }
  }
  return importDecl.getModuleSpecifierValue();
}

function populateTargetImports(
  managedProject: ManagedTsProject,
  targetSf: SourceFile,
  candidate: CheckedMoveCandidate,
  plan: MoveSymbolTransformPlan,
): void {
  for (const dep of candidate.semanticAnalysis.importDependencies) {
    const specifier = resolveImportSpecifierForTarget(
      managedProject,
      dep.importDeclaration,
      plan.targetFile,
      plan,
    );
    if (specifier === null) {
      continue;
    }
    const isTypeOnly = dep.importDeclaration.isTypeOnly() || (!dep.usedAsValue && dep.usedAsType);
    if (dep.kind === "named" && dep.importedName !== null) {
      addOrMergeNamedImport(targetSf, {
        specifier,
        importedName: dep.importedName,
        localName: dep.localName,
        isTypeOnly,
      });
    } else if (dep.kind === "default" || dep.kind === "namespace") {
      addOrMergeDefaultOrNamespaceImport(targetSf, {
        specifier,
        kind: dep.kind,
        localName: dep.localName,
        isTypeOnly,
      });
    }
  }

  if (candidate.semanticAnalysis.exportedLocalDependencies.length > 0) {
    const sourceSpecifier = buildRelativeModuleSpecifier(
      plan.targetFile,
      plan.sourceFile,
      plan.importExtensionStyle,
    );
    for (const localDep of candidate.semanticAnalysis.exportedLocalDependencies) {
      addOrMergeNamedImport(targetSf, {
        specifier: sourceSpecifier,
        importedName: localDep.name,
        localName: localDep.name,
        isTypeOnly: localDep.isTypeOnly,
      });
    }
  }
}

function buildTargetFileContent(
  managedProject: ManagedTsProject,
  candidate: CheckedMoveCandidate,
  plan: MoveSymbolTransformPlan,
  exportedDeclText: string,
): string {
  const scratchProject = new Project({
    useInMemoryFileSystem: true,
    skipLoadingLibFiles: true,
    compilerOptions: {
      target: ts.ScriptTarget.Latest,
      jsx: ts.JsxEmit.Preserve,
    },
  });

  try {
    const initialText = candidate.targetSourceFile?.getFullText() ?? "";
    const targetSf = scratchProject.createSourceFile(`/${plan.targetFile}`, initialText, {
      overwrite: true,
    });
    populateTargetImports(managedProject, targetSf, candidate, plan);

    const currentText = targetSf.getFullText();
    const trimmedEnd = currentText.trimEnd();
    if (trimmedEnd.length === 0) {
      return `${exportedDeclText}\n`;
    }
    return `${trimmedEnd}\n\n${exportedDeclText}\n`;
  } finally {
    for (const sf of scratchProject.getSourceFiles()) {
      scratchProject.removeSourceFile(sf);
    }
  }
}

function removeLocalExportOfSymbol(sourceFile: SourceFile, symbolName: string): void {
  for (const exportDecl of [...sourceFile.getExportDeclarations()]) {
    if (exportDecl.hasModuleSpecifier()) {
      continue;
    }
    for (const spec of [...exportDecl.getNamedExports()]) {
      if (spec.getName() === symbolName) {
        spec.remove();
      }
    }
    removeEmptyExportDeclaration(exportDecl);
  }
}

interface PrunableImportBinding {
  readonly specifier: string;
  readonly kind: "named" | "default" | "namespace";
  readonly localName: string;
}

function removeBindingFromImportDeclaration(
  decl: ImportDeclaration,
  binding: PrunableImportBinding,
): void {
  if (binding.kind === "named") {
    for (const spec of [...decl.getNamedImports()]) {
      const localName = spec.getAliasNode()?.getText() ?? spec.getName();
      if (localName === binding.localName) {
        spec.remove();
      }
    }
  } else if (binding.kind === "default" && decl.getDefaultImport()?.getText() === binding.localName) {
    decl.removeDefaultImport();
  } else if (binding.kind === "namespace" && decl.getNamespaceImport()?.getText() === binding.localName) {
    decl.removeNamespaceImport();
  }
  removeEmptyImportDeclaration(decl);
}

function pruneOrphanedSourceImports(
  sourceFile: SourceFile,
  prunableBindings: readonly PrunableImportBinding[],
): void {
  for (const binding of prunableBindings) {
    if (hasRemainingIdentifierUsage(sourceFile, binding.localName)) {
      continue;
    }
    for (const decl of [...sourceFile.getImportDeclarations()]) {
      if (decl.getModuleSpecifierValue() === binding.specifier) {
        removeBindingFromImportDeclaration(decl, binding);
      }
    }
  }
}

function rewriteSourceFileInMemory(
  candidate: CheckedMoveCandidate,
  plan: MoveSymbolTransformPlan,
  extracted: ReturnType<typeof extractDeclarationWithAttachedComments>,
): string {
  const sourceFile = candidate.sourceFile;
  const prunableBindings: readonly PrunableImportBinding[] =
    candidate.semanticAnalysis.importDependencies.map((dep) => ({
      specifier: dep.importDeclaration.getModuleSpecifierValue(),
      kind: dep.kind,
      localName: dep.localName,
    }));

  const originalText = sourceFile.getFullText();
  const withoutMoved =
    originalText.slice(0, extracted.removeStart) + originalText.slice(extracted.removeEnd);
  sourceFile.replaceWithText(withoutMoved);

  removeLocalExportOfSymbol(sourceFile, plan.symbolName);

  const sourceToTargetSpec = buildRelativeModuleSpecifier(
    plan.sourceFile,
    plan.targetFile,
    plan.importExtensionStyle,
  );

  if (plan.sourceStillReferencesSymbol) {
    addOrMergeNamedImport(sourceFile, {
      specifier: sourceToTargetSpec,
      importedName: plan.symbolName,
      localName: plan.symbolName,
      isTypeOnly: plan.isTypeOnlySymbol,
    });
  }

  if (plan.reExport !== null) {
    addOrMergeReExport(sourceFile, {
      specifier: plan.reExport.targetSpecifier,
      importedName: plan.reExport.symbolName,
      exportedName: plan.reExport.symbolName,
      isTypeOnly: plan.reExport.isTypeOnly,
    });
  }

  pruneOrphanedSourceImports(sourceFile, prunableBindings);

  const finalText = sourceFile.getFullText();
  return finalText.endsWith("\n") ? finalText : `${finalText}\n`;
}

function rewriteConsumerReExport(
  consumerFile: SourceFile,
  sourcePath: WorkspacePath,
  managedProject: ManagedTsProject,
  update: PlannedImportUpdate,
): void {
  for (const exp of [...consumerFile.getExportDeclarations()]) {
    if (!exp.hasModuleSpecifier()) {
      continue;
    }
    const resolved = exp.getModuleSpecifierSourceFile();
    if (resolved === undefined || managedProject.resolveWorkspacePath(resolved) !== sourcePath) {
      continue;
    }
    let matched = false;
    for (const spec of [...exp.getNamedExports()]) {
      const alias = spec.getAliasNode()?.getText() ?? spec.getName();
      if (spec.getName() === update.importedName && alias === update.localName) {
        spec.remove();
        matched = true;
      }
    }
    if (matched) {
      removeEmptyExportDeclaration(exp);
      addOrMergeReExport(consumerFile, {
        specifier: update.targetSpecifier,
        importedName: update.importedName,
        exportedName: update.localName,
        isTypeOnly: update.isTypeOnly,
      });
    }
  }
}

function rewriteConsumerImport(
  consumerFile: SourceFile,
  sourcePath: WorkspacePath,
  managedProject: ManagedTsProject,
  update: PlannedImportUpdate,
): void {
  for (const imp of [...consumerFile.getImportDeclarations()]) {
    const resolved = imp.getModuleSpecifierSourceFile();
    if (resolved === undefined || managedProject.resolveWorkspacePath(resolved) !== sourcePath) {
      continue;
    }
    if (update.kind === "namespace-import") {
      if (imp.getNamespaceImport()?.getText() === update.localName) {
        rewriteNamespaceMemberUsages(
          consumerFile,
          imp,
          update.importedName,
          update.targetSpecifier,
          update.isTypeOnly,
        );
      }
      continue;
    }
    let matched = false;
    for (const spec of [...imp.getNamedImports()]) {
      const localName = spec.getAliasNode()?.getText() ?? spec.getName();
      if (spec.getName() === update.importedName && localName === update.localName) {
        spec.remove();
        matched = true;
      }
    }
    if (matched) {
      removeEmptyImportDeclaration(imp);
      addOrMergeNamedImport(consumerFile, {
        specifier: update.targetSpecifier,
        importedName: update.importedName,
        localName: update.localName,
        isTypeOnly: update.isTypeOnly,
      });
    }
  }
}

function rewriteConsumerImportUpdate(
  consumerFile: SourceFile,
  sourcePath: WorkspacePath,
  managedProject: ManagedTsProject,
  update: PlannedImportUpdate,
): void {
  if (update.kind === "re-export") {
    rewriteConsumerReExport(consumerFile, sourcePath, managedProject, update);
    return;
  }
  rewriteConsumerImport(consumerFile, sourcePath, managedProject, update);
}

export function computeRewrittenFilesInMemory(input: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedMoveCandidate;
  readonly plan: MoveSymbolTransformPlan;
}): readonly RewrittenFileOutput[] {
  const { managedProject, candidate, plan } = input;
  const outputs = new Map<WorkspacePath, string>();

  // First rewrite consumers while sourceFile still has original AST structure for resolution.
  const updatesByFile = new Map<WorkspacePath, PlannedImportUpdate[]>();
  for (const update of plan.importUpdates) {
    const list = updatesByFile.get(update.file) ?? [];
    list.push(update);
    updatesByFile.set(update.file, list);
  }

  for (const [consumerPath, updates] of updatesByFile.entries()) {
    const consumerFile = managedProject.getSourceFile(consumerPath);
    if (consumerFile === null) {
      continue;
    }
    for (const update of updates) {
      rewriteConsumerImportUpdate(consumerFile, plan.sourceFile, managedProject, update);
    }
    outputs.set(consumerPath, consumerFile.getFullText());
  }

  // Build target content while sourceFile import declarations are still intact.
  const extracted = extractDeclarationWithAttachedComments(candidate.sourceFile, candidate.statement);
  const exportedDeclText = ensureExportedDeclarationText(candidate.statement, extracted);
  const targetContent = buildTargetFileContent(managedProject, candidate, plan, exportedDeclText);
  const sourceContent = rewriteSourceFileInMemory(candidate, plan, extracted);

  outputs.set(plan.sourceFile, sourceContent);
  outputs.set(plan.targetFile, targetContent);

  return plan.fileChanges.map((change) => {
    const content = outputs.get(change.file);
    if (content === undefined) {
      throw new Error(`Missing rewritten content for planned file '${change.file}'.`);
    }
    return { workspacePath: change.file, content };
  });
}
