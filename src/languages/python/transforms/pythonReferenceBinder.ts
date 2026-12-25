import { err, ok } from "../../../shared/result.js";
import type { Result } from "../../../shared/result.js";
import { compareWorkspacePaths } from "../../../shared/workspacePath.js";
import type { WorkspacePath } from "../../../shared/workspacePath.js";
import type {
  PlannedRenameEdit,
  RefactoringError,
  RenameEditKind,
} from "../../contracts/public.js";
import {
  recordPythonEditSpan,
  recordPythonNodeEdit,
  visitPythonExprNode,
} from "./pythonExprVisitor.js";
import type { PythonBinderState } from "./pythonExprVisitor.js";
import { PythonLexicalScopeStack } from "./pythonLexicalScope.js";
import type {
  PythonFileIndex,
  PythonParsedImport,
  PythonTopLevelDecl,
  PythonTransformProjectIndex,
} from "./pythonModuleIndex.js";
import type { PythonRenameScopeClosure } from "./pythonRenameClosure.js";

function collectRelevantImports(
  fileIndex: PythonFileIndex,
  target: PythonTopLevelDecl,
  exposedFiles: ReadonlySet<WorkspacePath>,
): {
  readonly moduleImports: readonly PythonParsedImport[];
  readonly fromImports: readonly PythonParsedImport[];
} {
  const moduleImports: PythonParsedImport[] = [];
  const fromImports: PythonParsedImport[] = [];
  for (const imp of fileIndex.imports) {
    if (imp.targetFile === null || !exposedFiles.has(imp.targetFile)) continue;
    if ((imp.kind === "module_import" || imp.kind === "from_submodule") && imp.dottedAccessPath.length > 0) {
      moduleImports.push(imp);
    } else if (imp.kind === "from_symbol" && imp.origName === target.shortName) {
      fromImports.push(imp);
    }
  }
  return { moduleImports, fromImports };
}

function recordImportAndAllEdits(
  state: PythonBinderState,
  fromImports: readonly PythonParsedImport[],
  isExposedFile: boolean,
): void {
  const isInit = state.fileIndex.file.workspacePath.endsWith("/__init__.py");
  for (const imp of fromImports) {
    if (imp.origNameNode !== null) {
      const kind: RenameEditKind =
        !imp.isAliased && isExposedFile && isInit ? "export-specifier" : "import-specifier";
      recordPythonNodeEdit(state, imp.origNameNode, kind);
    }
  }
  if (isExposedFile && state.fileIndex.dunderAll.kind === "static") {
    for (const entry of state.fileIndex.dunderAll.entries) {
      if (entry.value === state.target.shortName) {
        recordPythonEditSpan(
          state,
          entry.innerStart,
          entry.innerEnd,
          entry.line,
          entry.column,
          "export-specifier",
        );
      }
    }
  }
}

function bindEditsForSingleFile(params: {
  readonly fileIndex: PythonFileIndex;
  readonly target: PythonTopLevelDecl;
  readonly newName: string;
  readonly exposedFiles: ReadonlySet<WorkspacePath>;
  readonly out: PlannedRenameEdit[];
}): RefactoringError | null {
  const { fileIndex, target, newName, exposedFiles, out } = params;
  const filePath = fileIndex.file.workspacePath;
  const isExposedFile = exposedFiles.has(filePath);
  const { moduleImports, fromImports } = collectRelevantImports(fileIndex, target, exposedFiles);

  const state: PythonBinderState = {
    fileIndex,
    target,
    newName,
    hasUnaliasedBinding: isExposedFile,
    modulePaths: moduleImports.map((imp) => imp.dottedAccessPath),
    scope: new PythonLexicalScopeStack(),
    edits: [],
    seenOffsets: new Set<number>(),
    error: null,
  };

  if (filePath === target.file) recordPythonNodeEdit(state, target.nameNode, "declaration");
  recordImportAndAllEdits(state, fromImports, isExposedFile);
  if (state.error === null && (state.hasUnaliasedBinding || state.modulePaths.length > 0)) {
    visitPythonExprNode(fileIndex.file.tree.rootNode, state);
  }
  if (state.error !== null) return state.error;
  out.push(...state.edits);
  return null;
}

export function bindPythonRenameEdits(params: {
  readonly projectIndex: PythonTransformProjectIndex;
  readonly closure: PythonRenameScopeClosure;
  readonly target: PythonTopLevelDecl;
  readonly newName: string;
}): Result<readonly PlannedRenameEdit[], RefactoringError> {
  const { projectIndex, closure, target, newName } = params;
  const edits: PlannedRenameEdit[] = [];

  for (const filePath of [...closure.scopeFiles].sort(compareWorkspacePaths)) {
    const fileIndex = projectIndex.fileIndexByPath.get(filePath);
    if (fileIndex === undefined) continue;
    const errRes = bindEditsForSingleFile({
      fileIndex,
      target,
      newName,
      exposedFiles: closure.exposedFiles,
      out: edits,
    });
    if (errRes !== null) return err(errRes);
  }

  edits.sort((left, right) => {
    const byFile = compareWorkspacePaths(left.file, right.file);
    if (byFile !== 0) return byFile;
    return left.start !== right.start ? left.start - right.start : left.end - right.end;
  });
  return ok(edits);
}
