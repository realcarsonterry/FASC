import type { SourceFile } from "ts-morph";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { PlannedImportUpdate } from "../../contracts/public.js";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import {
  addOrMergeNamedImport,
  addOrMergeReExport,
  removeEmptyExportDeclaration,
  removeEmptyImportDeclaration,
  rewriteNamespaceMemberUsages,
} from "./astImportHelpers.js";
import type { LocalFileStyle } from "./styleAndCommentFidelity.js";

export function rewriteConsumerReExport(
  consumerFile: SourceFile,
  sourcePath: WorkspacePath,
  managedProject: ManagedTsProject,
  update: PlannedImportUpdate,
  consumerStyle: LocalFileStyle,
): void {
  for (const exp of [...consumerFile.getExportDeclarations()]) {
    if (!exp.hasModuleSpecifier()) continue;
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
      addOrMergeReExport(
        consumerFile,
        {
          specifier: update.targetSpecifier,
          importedName: update.importedName,
          exportedName: update.localName,
          isTypeOnly: update.isTypeOnly,
        },
        consumerStyle,
      );
    }
  }
}

export function rewriteConsumerImport(
  consumerFile: SourceFile,
  sourcePath: WorkspacePath,
  managedProject: ManagedTsProject,
  update: PlannedImportUpdate,
  consumerStyle: LocalFileStyle,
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
      addOrMergeNamedImport(
        consumerFile,
        {
          specifier: update.targetSpecifier,
          importedName: update.importedName,
          localName: update.localName,
          isTypeOnly: update.isTypeOnly,
        },
        consumerStyle,
      );
    }
  }
}
