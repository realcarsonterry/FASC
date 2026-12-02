import { Node, SyntaxKind } from "ts-morph";
import type { SourceFile } from "ts-morph";
import type { ManagedTsProject } from "../../platform/ts-project/managedTsProject.js";
import { compareWorkspacePaths, createWorkspacePath } from "../../shared/workspacePath.js";
import type { WorkspacePath } from "../../shared/workspacePath.js";
import type { PlannedRenameEdit } from "./domain/refactoringTypes.js";
import type { CheckedRenameCandidate } from "./renameSupportChecker.js";

const DEFAULT_PUBLIC_API_ENTRY_CANDIDATES = [
  "src/index.ts",
  "index.ts",
  "src/index.tsx",
  "index.tsx",
] as const;

function resolvePublicApiEntryFiles(
  managedProject: ManagedTsProject,
  explicitEntries: readonly WorkspacePath[] | undefined,
): readonly { readonly workspacePath: WorkspacePath; readonly sourceFile: SourceFile }[] {
  if (explicitEntries !== undefined && explicitEntries.length > 0) {
    const unique = [...new Set(explicitEntries)].sort(compareWorkspacePaths);
    const resolved: { readonly workspacePath: WorkspacePath; readonly sourceFile: SourceFile }[] = [];
    for (const entryPath of unique) {
      const sf = managedProject.getSourceFile(entryPath);
      if (sf !== null) {
        resolved.push({ workspacePath: entryPath, sourceFile: sf });
      }
    }
    return resolved;
  }

  for (const rawCandidate of DEFAULT_PUBLIC_API_ENTRY_CANDIDATES) {
    const parsed = createWorkspacePath(rawCandidate);
    if (!parsed.ok) {
      continue;
    }
    const sf = managedProject.getSourceFile(parsed.value);
    if (sf !== null) {
      return [{ workspacePath: parsed.value, sourceFile: sf }];
    }
  }
  return [];
}

function doesEntryReExportViaStar(
  managedProject: ManagedTsProject,
  entryFile: SourceFile,
  targetSourcePath: WorkspacePath,
  visited: Set<WorkspacePath>,
): boolean {
  const entryPath = managedProject.resolveWorkspacePath(entryFile);
  if (entryPath === null || visited.has(entryPath)) {
    return false;
  }
  visited.add(entryPath);

  for (const exp of entryFile.getExportDeclarations()) {
    if (!exp.isNamespaceExport() || exp.getNamespaceExport() !== undefined) {
      continue;
    }
    const targetSf = exp.getModuleSpecifierSourceFile();
    if (targetSf === undefined) {
      continue;
    }
    const resolvedPath = managedProject.resolveWorkspacePath(targetSf);
    if (resolvedPath === targetSourcePath) {
      return true;
    }
    if (doesEntryReExportViaStar(managedProject, targetSf, targetSourcePath, visited)) {
      return true;
    }
  }
  return false;
}

function hasUnaliasedExportSpecifierRename(
  entryPath: WorkspacePath,
  entryFile: SourceFile,
  oldName: string,
  edits: readonly PlannedRenameEdit[],
): boolean {
  return edits.some((edit) => {
    if (edit.file !== entryPath || edit.kind !== "export-specifier") {
      return false;
    }
    if (edit.replacementText.endsWith(` as ${oldName}`)) {
      return false;
    }
    const node = entryFile.getDescendantAtPos(edit.start);
    const exportSpec = node?.getFirstAncestorByKind(SyntaxKind.ExportSpecifier);
    return exportSpec !== undefined && exportSpec.getAliasNode() === undefined;
  });
}

export function detectPublicApiImpact(input: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedRenameCandidate;
  readonly edits: readonly PlannedRenameEdit[];
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
}): {
  readonly affectsPublicApi: boolean;
  readonly publicApiEntryFilesAffected: readonly WorkspacePath[];
} {
  const { managedProject, candidate, edits, publicApiEntryFiles } = input;
  if (!candidate.indexedSymbol.isExported) {
    return { affectsPublicApi: false, publicApiEntryFilesAffected: [] };
  }

  const entries = resolvePublicApiEntryFiles(managedProject, publicApiEntryFiles);
  const affected: WorkspacePath[] = [];
  const oldName = candidate.indexedSymbol.name;

  for (const entry of entries) {
    const directExportInEntry =
      entry.workspacePath === candidate.sourcePath &&
      Node.isExportable(candidate.statement) &&
      candidate.statement.isExported();

    const entryAffected =
      directExportInEntry ||
      hasUnaliasedExportSpecifierRename(entry.workspacePath, entry.sourceFile, oldName, edits) ||
      doesEntryReExportViaStar(managedProject, entry.sourceFile, candidate.sourcePath, new Set());

    if (entryAffected) {
      affected.push(entry.workspacePath);
    }
  }

  affected.sort(compareWorkspacePaths);
  return {
    affectsPublicApi: affected.length > 0,
    publicApiEntryFilesAffected: affected,
  };
}
