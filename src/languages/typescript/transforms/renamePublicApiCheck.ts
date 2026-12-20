import { Node, SyntaxKind } from "ts-morph";
import type { SourceFile } from "ts-morph";
import type { ManagedTsProject } from "../runtime/managedTsProject.js";
import { resolveTsPublicApiEntries } from "../runtime/entryResolution.js";
import { normalizeApiScopeSelection } from "../../contracts/public.js";
import type { TsResolvedEntryFile } from "../runtime/entryResolution.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type { ApiScopeRequest, CaptureUnifiedPublicApiInput } from "../../contracts/public.js";
import type { PlannedRenameEdit } from "../../contracts/public.js";
import type { CheckedRenameCandidate } from "./renameSupportChecker.js";
import { createLanguageId } from "../../../shared/languageId.js";
import type { LanguageId } from "../../../shared/languageId.js";

function resolveTsLanguageId(): LanguageId {
  const parsed = createLanguageId("typescript");
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

const TS_LANGUAGE_ID: LanguageId = resolveTsLanguageId();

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

function resolveProtectedEntries(
  managedProject: ManagedTsProject,
  publicApiEntryFiles: readonly WorkspacePath[] | undefined,
  publicApiScope: ApiScopeRequest | undefined,
): { readonly entries: readonly TsResolvedEntryFile[]; readonly unresolvedReason: string | null } {
  const captureInput: CaptureUnifiedPublicApiInput = {
    ...(publicApiEntryFiles !== undefined ? { entryFiles: publicApiEntryFiles } : {}),
    ...(publicApiScope !== undefined ? { scope: publicApiScope } : {}),
  };
  const selection = normalizeApiScopeSelection(captureInput, TS_LANGUAGE_ID);
  if (!selection.ok) {
    return { entries: [], unresolvedReason: selection.error.message };
  }
  const resolved = resolveTsPublicApiEntries({
    managedProject,
    languageId: TS_LANGUAGE_ID,
    projectRootPath: ".",
    selection: selection.value,
  });
  if (!resolved.ok) {
    return { entries: [], unresolvedReason: resolved.error.message };
  }
  return { entries: resolved.value.entries, unresolvedReason: null };
}

export function detectPublicApiImpact(input: {
  readonly managedProject: ManagedTsProject;
  readonly candidate: CheckedRenameCandidate;
  readonly edits: readonly PlannedRenameEdit[];
  readonly publicApiEntryFiles?: readonly WorkspacePath[];
  readonly publicApiScope?: ApiScopeRequest;
}): {
  readonly affectsPublicApi: boolean;
  readonly publicApiEntryFilesAffected: readonly WorkspacePath[];
  /**
   * Non-null when the protection scope could not be resolved. The rename precheck then reports
   * no protected entry (unchanged legacy behaviour); the authoritative block stays the Public
   * API gate, which fails closed on an unresolved scope.
   */
  readonly scopeUnresolvedReason: string | null;
} {
  const { managedProject, candidate, edits } = input;
  if (!candidate.indexedSymbol.isExported) {
    return { affectsPublicApi: false, publicApiEntryFilesAffected: [], scopeUnresolvedReason: null };
  }

  const { entries, unresolvedReason } = resolveProtectedEntries(
    managedProject,
    input.publicApiEntryFiles,
    input.publicApiScope,
  );
  // One file may appear under several exports keys; report each affected file once.
  const affected = new Set<WorkspacePath>();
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
      affected.add(entry.workspacePath);
    }
  }

  const affectedFiles = [...affected].sort(compareWorkspacePaths);
  return {
    affectsPublicApi: affectedFiles.length > 0,
    publicApiEntryFilesAffected: affectedFiles,
    scopeUnresolvedReason: unresolvedReason,
  };
}
