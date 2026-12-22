import { Project, ts } from "ts-morph";
import type { ImportDeclaration, SourceFile, Statement } from "ts-morph";
import { ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  MoveSymbolTransformPlan,
  PlannedImportUpdate,
  RefactoringError,
} from "../../contracts/public.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import {
  addOrMergeDefaultOrNamespaceImport,
  addOrMergeNamedImport,
  addOrMergeReExport,
  ensureExportedDeclarationText,
  hasRemainingIdentifierUsage,
  removeEmptyExportDeclaration,
  removeEmptyImportDeclaration,
} from "./astImportHelpers.js";
import { rewriteConsumerImport, rewriteConsumerReExport } from "./consumerImportRewriter.js";
import { buildRelativeModuleSpecifier } from "./movePlanner.js";
import {
  detectLocalFileStyle,
  extractOwnedDeclarationRange,
  restoreFileBomAndEol,
} from "./styleAndCommentFidelity.js";
import type { LocalFileStyle, OwnedDeclarationRange } from "./styleAndCommentFidelity.js";
import type { CheckedMoveCandidate } from "./supportChecker.js";

export interface RewrittenFileOutput {
  readonly workspacePath: WorkspacePath;
  readonly content: string;
}

interface ExtractedMovedStatement {
  readonly statement: Statement;
  readonly isPrimary: boolean;
  readonly range: OwnedDeclarationRange;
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
    if (depPath === targetPath) return null;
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
  targetStyle: LocalFileStyle,
): void {
  for (const dep of candidate.semanticAnalysis.importDependencies) {
    const specifier = resolveImportSpecifierForTarget(
      managedProject,
      dep.importDeclaration,
      plan.targetFile,
      plan,
    );
    if (specifier === null) continue;
    const isTypeOnly = dep.importDeclaration.isTypeOnly() || (!dep.usedAsValue && dep.usedAsType);
    if (dep.kind === "named" && dep.importedName !== null) {
      addOrMergeNamedImport(
        targetSf,
        { specifier, importedName: dep.importedName, localName: dep.localName, isTypeOnly },
        targetStyle,
      );
    } else if (dep.kind === "default" || dep.kind === "namespace") {
      addOrMergeDefaultOrNamespaceImport(
        targetSf,
        { specifier, kind: dep.kind, localName: dep.localName, isTypeOnly },
        targetStyle,
      );
    }
  }

  if (candidate.semanticAnalysis.exportedLocalDependencies.length > 0) {
    const sourceSpecifier = buildRelativeModuleSpecifier(
      plan.targetFile,
      plan.sourceFile,
      plan.importExtensionStyle,
    );
    for (const localDep of candidate.semanticAnalysis.exportedLocalDependencies) {
      addOrMergeNamedImport(
        targetSf,
        {
          specifier: sourceSpecifier,
          importedName: localDep.name,
          localName: localDep.name,
          isTypeOnly: localDep.isTypeOnly,
        },
        targetStyle,
      );
    }
  }
}

function buildTargetFileContent(
  managedProject: ManagedTsProject,
  candidate: CheckedMoveCandidate,
  plan: MoveSymbolTransformPlan,
  declarationsBlock: string,
  sourceStyle: LocalFileStyle,
): string {
  const scratchProject = new Project({
    useInMemoryFileSystem: true,
    skipLoadingLibFiles: true,
    compilerOptions: { target: ts.ScriptTarget.Latest, jsx: ts.JsxEmit.Preserve },
  });

  try {
    const initialText = candidate.targetSourceFile?.getFullText() ?? "";
    const targetStyle =
      initialText.length > 0
        ? detectLocalFileStyle(initialText)
        : { ...sourceStyle, hasBom: false, trailingNewline: true };
    const cleanInitial = initialText.startsWith("\uFEFF") ? initialText.slice(1) : initialText;
    const targetSf = scratchProject.createSourceFile(`/${plan.targetFile}`, cleanInitial, {
      overwrite: true,
    });
    populateTargetImports(managedProject, targetSf, candidate, plan, targetStyle);

    const currentText = targetSf.getFullText();
    const trimmedEnd = currentText.trimEnd();
    const combined =
      trimmedEnd.length === 0 ? `${declarationsBlock}\n` : `${trimmedEnd}\n\n${declarationsBlock}\n`;
    return restoreFileBomAndEol(combined, targetStyle);
  } finally {
    for (const sf of scratchProject.getSourceFiles()) scratchProject.removeSourceFile(sf);
  }
}

function removeLocalExportOfSymbol(sourceFile: SourceFile, symbolName: string): void {
  for (const exportDecl of [...sourceFile.getExportDeclarations()]) {
    if (exportDecl.hasModuleSpecifier()) continue;
    for (const spec of [...exportDecl.getNamedExports()]) {
      if (spec.getName() === symbolName) spec.remove();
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
      if (localName === binding.localName) spec.remove();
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
    if (hasRemainingIdentifierUsage(sourceFile, binding.localName)) continue;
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
  extractedList: readonly ExtractedMovedStatement[],
  sourceStyle: LocalFileStyle,
): string {
  const sourceFile = candidate.sourceFile;
  const prunableBindings: readonly PrunableImportBinding[] =
    candidate.semanticAnalysis.importDependencies.map((dep) => ({
      specifier: dep.importDeclaration.getModuleSpecifierValue(),
      kind: dep.kind,
      localName: dep.localName,
    }));

  // Remove all moved statements in descending offset order so offsets stay exact.
  let updatedText = sourceFile.getFullText();
  const descending = [...extractedList].sort((l, r) => r.range.removeStart - l.range.removeStart);
  for (const item of descending) {
    updatedText = updatedText.slice(0, item.range.removeStart) + updatedText.slice(item.range.removeEnd);
  }
  const cleanUpdated = updatedText.startsWith("\uFEFF") ? updatedText.slice(1) : updatedText;
  sourceFile.replaceWithText(cleanUpdated);

  removeLocalExportOfSymbol(sourceFile, plan.symbolName);

  const sourceToTargetSpec = buildRelativeModuleSpecifier(
    plan.sourceFile,
    plan.targetFile,
    plan.importExtensionStyle,
  );
  if (plan.sourceStillReferencesSymbol) {
    addOrMergeNamedImport(
      sourceFile,
      {
        specifier: sourceToTargetSpec,
        importedName: plan.symbolName,
        localName: plan.symbolName,
        isTypeOnly: plan.isTypeOnlySymbol,
      },
      sourceStyle,
    );
  }
  if (plan.reExport !== null) {
    addOrMergeReExport(
      sourceFile,
      {
        specifier: plan.reExport.targetSpecifier,
        importedName: plan.reExport.symbolName,
        exportedName: plan.reExport.symbolName,
        isTypeOnly: plan.reExport.isTypeOnly,
      },
      sourceStyle,
    );
  }
  pruneOrphanedSourceImports(sourceFile, prunableBindings);
  const finalText = sourceFile.getFullText();
  const ensured = finalText.endsWith("\n") ? finalText : `${finalText}\n`;
  return restoreFileBomAndEol(ensured, sourceStyle);
}

function extractAllMovedStatements(
  candidate: CheckedMoveCandidate,
): Result<readonly ExtractedMovedStatement[], RefactoringError> {
  const rawList: { readonly statement: Statement; readonly isPrimary: boolean }[] = [
    { statement: candidate.statement, isPrimary: true },
    ...candidate.semanticAnalysis.movedPrivateBindings.map((b) => ({
      statement: b.statement,
      isPrimary: false,
    })),
  ].sort((l, r) => l.statement.getStart() - r.statement.getStart());

  const extracted: ExtractedMovedStatement[] = [];
  for (const item of rawList) {
    const rangeRes = extractOwnedDeclarationRange({
      sourceFile: candidate.sourceFile,
      sourcePath: candidate.sourcePath,
      symbolId: candidate.indexedSymbol.symbolId,
      statement: item.statement,
    });
    if (!rangeRes.ok) return rangeRes;
    extracted.push({ statement: item.statement, isPrimary: item.isPrimary, range: rangeRes.value });
  }
  return ok(extracted);
}

export function computeRewrittenFilesInMemory(input: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedMoveCandidate;
  readonly plan: MoveSymbolTransformPlan;
}): Result<readonly RewrittenFileOutput[], RefactoringError> {
  const { managedProject, candidate, plan } = input;
  const outputs = new Map<WorkspacePath, string>();

  const updatesByFile = new Map<WorkspacePath, PlannedImportUpdate[]>();
  for (const update of plan.importUpdates) {
    const list = updatesByFile.get(update.file) ?? [];
    list.push(update);
    updatesByFile.set(update.file, list);
  }

  for (const [consumerPath, updates] of updatesByFile.entries()) {
    const consumerFile = managedProject.getSourceFile(consumerPath);
    if (consumerFile === null) continue;
    const consumerStyle = detectLocalFileStyle(consumerFile.getFullText());
    for (const update of updates) {
      if (update.kind === "re-export") {
        rewriteConsumerReExport(consumerFile, plan.sourceFile, managedProject, update, consumerStyle);
      } else {
        rewriteConsumerImport(consumerFile, plan.sourceFile, managedProject, update, consumerStyle);
      }
    }
    outputs.set(consumerPath, restoreFileBomAndEol(consumerFile.getFullText(), consumerStyle));
  }

  const sourceStyle = detectLocalFileStyle(candidate.sourceFile.getFullText());
  const extractedRes = extractAllMovedStatements(candidate);
  if (!extractedRes.ok) return extractedRes;

  const declarationsBlock = extractedRes.value
    .map((item) =>
      item.isPrimary
        ? ensureExportedDeclarationText(item.statement, item.range)
        : item.range.declarationText,
    )
    .join("\n\n");

  const targetContent = buildTargetFileContent(
    managedProject,
    candidate,
    plan,
    declarationsBlock,
    sourceStyle,
  );
  const sourceContent = rewriteSourceFileInMemory(candidate, plan, extractedRes.value, sourceStyle);

  outputs.set(plan.sourceFile, sourceContent);
  outputs.set(plan.targetFile, targetContent);

  return ok(
    plan.fileChanges.map((change) => {
      const content = outputs.get(change.file);
      if (content === undefined) {
        throw new Error(`Missing rewritten content for planned file '${change.file}'.`);
      }
      return { workspacePath: change.file, content };
    }),
  );
}
