import { Node, SyntaxKind } from "ts-morph";
import type {
  ExportDeclaration,
  ImportDeclaration,
  SourceFile,
} from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import { err, ok } from "../../shared/result.js";
import type { Result } from "../../shared/result.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type {
  ImportExtensionStyle,
  PlannedImportUpdate,
  RefactoringError,
} from "./domain/refactoringTypes.js";
import type { CheckedMoveCandidate } from "./supportChecker.js";

export interface ConsumerScanResult {
  readonly importUpdates: readonly PlannedImportUpdate[];
  readonly affectedConsumers: ReadonlyMap<WorkspacePath, SourceFile>;
  readonly consumersDroppingSourceEdge: ReadonlySet<WorkspacePath>;
}

type BuildSpecifierFn = (
  fromFile: WorkspacePath,
  toFile: WorkspacePath,
  style: ImportExtensionStyle,
) => string;

function getAccessedMemberName(node: Node): string | null {
  const parent = node.getParent();
  if (parent === undefined) {
    return null;
  }
  if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === node) {
    return parent.getName();
  }
  if (Node.isQualifiedName(parent) && parent.getLeft() === node) {
    return parent.getRight().getText();
  }
  return null;
}

function inspectNamespaceImportUsages(
  managedProject: ManagedTsProject,
  consumerFile: SourceFile,
  consumerPath: WorkspacePath,
  importDecl: ImportDeclaration,
  candidate: CheckedMoveCandidate,
  targetSpecifier: string,
  updates: PlannedImportUpdate[],
): { readonly error?: RefactoringError; readonly hasOtherMember: boolean } {
  const nsImport = importDecl.getNamespaceImport();
  if (nsImport === undefined) {
    return { hasOtherMember: false };
  }

  const nsName = nsImport.getText();
  const symbolName = candidate.indexedSymbol.name;
  const refs = managedProject.getLanguageService().findReferences(nsImport);
  let usesMovedSymbol = false;
  let hasOtherMember = false;

  for (const referenced of refs) {
    for (const ref of referenced.getReferences()) {
      if (ref.getSourceFile() !== consumerFile) {
        continue;
      }
      const node = ref.getNode();
      if (node.getFirstAncestorByKind(SyntaxKind.NamespaceImport) !== undefined) {
        continue;
      }
      const memberName = getAccessedMemberName(node);
      if (memberName === null) {
        const { line, column } = consumerFile.getLineAndColumnAtPos(node.getStart());
        return {
          error: {
            code: "UNSAFE_REFERENCE_PATTERN",
            message: `Namespace import '${nsName}' is used as a whole object or dynamically indexed in '${consumerPath}', which is unsafe when preserveReExport is false.`,
            evidence: { symbolId: candidate.indexedSymbol.symbolId, file: consumerPath, position: { line, column } },
          },
          hasOtherMember: true,
        };
      }
      if (memberName === symbolName) {
        usesMovedSymbol = true;
      } else {
        hasOtherMember = true;
      }
    }
  }

  if (usesMovedSymbol) {
    const { line } = consumerFile.getLineAndColumnAtPos(importDecl.getStart());
    updates.push({
      file: consumerPath,
      kind: "namespace-import",
      existingSpecifier: importDecl.getModuleSpecifierValue(),
      targetSpecifier,
      importedName: symbolName,
      localName: nsName,
      isTypeOnly: candidate.isTypeOnlySymbol || importDecl.isTypeOnly(),
      line,
    });
  }
  return { hasOtherMember };
}

function inspectConsumerImportDeclaration(
  managedProject: ManagedTsProject,
  consumerFile: SourceFile,
  consumerPath: WorkspacePath,
  importDecl: ImportDeclaration,
  candidate: CheckedMoveCandidate,
  targetSpecifier: string,
  updates: PlannedImportUpdate[],
): { readonly error?: RefactoringError; readonly retainsSourceEdge: boolean } {
  const nsOutcome = inspectNamespaceImportUsages(
    managedProject,
    consumerFile,
    consumerPath,
    importDecl,
    candidate,
    targetSpecifier,
    updates,
  );
  if (nsOutcome.error !== undefined) {
    return { error: nsOutcome.error, retainsSourceEdge: true };
  }

  let retainsSourceEdge = importDecl.getDefaultImport() !== undefined || nsOutcome.hasOtherMember;
  const symbolName = candidate.indexedSymbol.name;
  for (const spec of importDecl.getNamedImports()) {
    if (spec.getName() !== symbolName) {
      retainsSourceEdge = true;
      continue;
    }
    const localName = spec.getAliasNode()?.getText() ?? symbolName;
    const isTypeOnly = candidate.isTypeOnlySymbol || importDecl.isTypeOnly() || spec.isTypeOnly();
    const kind = localName !== symbolName ? "aliased-import" : isTypeOnly ? "type-import" : "value-import";
    const { line } = consumerFile.getLineAndColumnAtPos(spec.getStart());
    updates.push({
      file: consumerPath,
      kind,
      existingSpecifier: importDecl.getModuleSpecifierValue(),
      targetSpecifier,
      importedName: symbolName,
      localName,
      isTypeOnly,
      line,
    });
  }
  return { retainsSourceEdge };
}

function inspectConsumerExportDeclaration(
  consumerFile: SourceFile,
  consumerPath: WorkspacePath,
  exportDecl: ExportDeclaration,
  candidate: CheckedMoveCandidate,
  targetSpecifier: string,
  updates: PlannedImportUpdate[],
): { readonly error?: RefactoringError; readonly retainsSourceEdge: boolean } {
  if (exportDecl.isNamespaceExport()) {
    const { line, column } = consumerFile.getLineAndColumnAtPos(exportDecl.getStart());
    return {
      error: {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `File '${consumerPath}' uses 'export *' from '${candidate.sourcePath}', which cannot be safely rewritten when preserveReExport is false.`,
        evidence: { symbolId: candidate.indexedSymbol.symbolId, file: consumerPath, position: { line, column } },
      },
      retainsSourceEdge: true,
    };
  }

  const symbolName = candidate.indexedSymbol.name;
  let retainsSourceEdge = false;
  for (const spec of exportDecl.getNamedExports()) {
    if (spec.getName() !== symbolName) {
      retainsSourceEdge = true;
      continue;
    }
    const localName = spec.getAliasNode()?.getText() ?? symbolName;
    const isTypeOnly = candidate.isTypeOnlySymbol || exportDecl.isTypeOnly() || spec.isTypeOnly();
    const { line } = consumerFile.getLineAndColumnAtPos(spec.getStart());
    updates.push({
      file: consumerPath,
      kind: "re-export",
      existingSpecifier: exportDecl.getModuleSpecifierValue() ?? "",
      targetSpecifier,
      importedName: symbolName,
      localName,
      isTypeOnly,
      line,
    });
  }
  return { retainsSourceEdge };
}

function checkCommonJsImportEquals(
  sourceFile: SourceFile,
  workspacePath: WorkspacePath,
  candidate: CheckedMoveCandidate,
): RefactoringError | null {
  for (const impEq of sourceFile.getDescendantsOfKind(SyntaxKind.ImportEqualsDeclaration)) {
    if (impEq.getExternalModuleReferenceSourceFile() === candidate.sourceFile) {
      const { line, column } = sourceFile.getLineAndColumnAtPos(impEq.getStart());
      return {
        code: "UNSAFE_REFERENCE_PATTERN",
        message: `CommonJS 'import = require(...)' in '${workspacePath}' cannot be safely rewritten when preserveReExport is false.`,
        evidence: { symbolId: candidate.indexedSymbol.symbolId, file: workspacePath, position: { line, column } },
      };
    }
  }
  return null;
}

function scanSingleConsumerFile(
  managedProject: ManagedTsProject,
  workspacePath: WorkspacePath,
  sourceFile: SourceFile,
  candidate: CheckedMoveCandidate,
  targetSpecifier: string,
  updates: PlannedImportUpdate[],
): Result<{ readonly referencedSource: boolean; readonly retainsSourceEdge: boolean }, RefactoringError> {
  const cjsErr = checkCommonJsImportEquals(sourceFile, workspacePath, candidate);
  if (cjsErr !== null) {
    return err(cjsErr);
  }

  let referencedSource = false;
  let retainsSourceEdge = false;
  for (const imp of sourceFile.getImportDeclarations()) {
    if (imp.getModuleSpecifierSourceFile() !== candidate.sourceFile) {
      continue;
    }
    referencedSource = true;
    const outcome = inspectConsumerImportDeclaration(
      managedProject,
      sourceFile,
      workspacePath,
      imp,
      candidate,
      targetSpecifier,
      updates,
    );
    if (outcome.error !== undefined) {
      return err(outcome.error);
    }
    retainsSourceEdge = retainsSourceEdge || outcome.retainsSourceEdge;
  }

  for (const exp of sourceFile.getExportDeclarations()) {
    if (!exp.hasModuleSpecifier() || exp.getModuleSpecifierSourceFile() !== candidate.sourceFile) {
      continue;
    }
    referencedSource = true;
    const outcome = inspectConsumerExportDeclaration(
      sourceFile,
      workspacePath,
      exp,
      candidate,
      targetSpecifier,
      updates,
    );
    if (outcome.error !== undefined) {
      return err(outcome.error);
    }
    retainsSourceEdge = retainsSourceEdge || outcome.retainsSourceEdge;
  }

  return ok({ referencedSource, retainsSourceEdge });
}

export function scanConsumerUpdates(
  managedProject: ManagedTsProject,
  candidate: CheckedMoveCandidate,
  extensionStyle: ImportExtensionStyle,
  buildSpecifier: BuildSpecifierFn,
): Result<ConsumerScanResult, RefactoringError> {
  const updates: PlannedImportUpdate[] = [];
  const affectedConsumers = new Map<WorkspacePath, SourceFile>();
  const consumersDroppingSourceEdge = new Set<WorkspacePath>();

  for (const { workspacePath, sourceFile } of managedProject.getWorkspaceSourceFiles()) {
    if (workspacePath === candidate.sourcePath) {
      continue;
    }
    const startLen = updates.length;
    const targetSpecifier = buildSpecifier(workspacePath, candidate.targetPath, extensionStyle);
    const fileResult = scanSingleConsumerFile(
      managedProject,
      workspacePath,
      sourceFile,
      candidate,
      targetSpecifier,
      updates,
    );
    if (!fileResult.ok) {
      return fileResult;
    }
    if (updates.length > startLen) {
      affectedConsumers.set(workspacePath, sourceFile);
      if (fileResult.value.referencedSource && !fileResult.value.retainsSourceEdge) {
        consumersDroppingSourceEdge.add(workspacePath);
      }
    }
  }

  return ok({ importUpdates: updates, affectedConsumers, consumersDroppingSourceEdge });
}
